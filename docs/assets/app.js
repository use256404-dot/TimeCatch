(function () {
  "use strict";

  const logic = globalThis.TimeCatchLogic;
  const byId = (id) => document.getElementById(id);
  const form = byId("commute-form");
  const segmentList = byId("segment-list");
  const scenarioView = byId("scenario-view");
  const wideLayout = matchMedia("(min-width: 1024px)");
  const dialog = byId("saved-dialog");
  const savedEditor = byId("saved-editor");
  const storagePrefix = "timecatch:v1:condition:";
  const durationFields = ["transfer", "station", "delay", "buffer"];
  const statusLabels = { safe: "여유", caution: "주의", danger: "위험" };
  const statusSymbols = { safe: "✓", caution: "!", danger: "×" };
  const scenarioMetrics = [
    ["arrival", "승강장 도착 예상"], ["slack", "남은 여유"], ["possible", "탑승 가능 여부"],
    ["risk", "위험도"], ["recommendation", "권장 출발"],
  ];
  const numberFormat = new Intl.NumberFormat("ko-KR");
  const minutes = (amount) => `${numberFormat.format(amount)}분`;
  const manualResultSource = "직접 입력한 이동 조건 기준";
  let segmentSequence = 0;
  let baseline = null;
  let alternatives = freshAlternatives();
  let announcementTimer;
  let dialogReturnFocus;
  let editorDraft;
  let pendingDelete;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function freshAlternatives() {
    return [5, 10].map((extra) => ({ extra, value: "", edited: false }));
  }

  function showNotice(node, message, isError = false) {
    node.textContent = message;
    node.hidden = !message;
    node.classList.toggle("notice-error", isError);
  }

  function setError(fields, error, message) {
    error.textContent = message;
    error.hidden = !message;
    for (const field of fields) {
      field.dataset.errorId = error.id;
      const descriptions = (field.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== error.id);
      if (message) {
        field.setAttribute("aria-invalid", "true");
        descriptions.push(error.id);
      } else {
        field.removeAttribute("aria-invalid");
      }
      if (descriptions.length) field.setAttribute("aria-describedby", descriptions.join(" "));
      else field.removeAttribute("aria-describedby");
    }
  }

  function syncSegmentLabels() {
    const rows = [...segmentList.children];
    rows.forEach((row, index) => {
      const position = index + 1;
      const name = row.querySelector("[data-segment-name]");
      const segmentName = name.value.trim();
      row.querySelector("[data-segment-name-label]").textContent = `구간 ${position} 이름`;
      row.querySelector("[data-segment-minutes-label]").textContent = `구간 ${position} 소요시간`;
      const remove = row.querySelector("button");
      remove.disabled = rows.length === 1;
      remove.setAttribute("aria-label", segmentName ? `${segmentName} 구간 삭제` : `구간 ${position} 삭제`);
    });
  }

  function addSegment(values = {}, focus = false) {
    const row = byId("segment-template").content.firstElementChild.cloneNode(true);
    const index = ++segmentSequence;
    for (const [field, value] of [["name", values.name ?? ""], ["minutes", values.minutes ?? ""]]) {
      const input = row.querySelector(`[data-segment-${field}]`);
      input.id = `segment-${index}-${field}`;
      input.value = value;
      row.querySelector(`[data-segment-${field}-label]`).htmlFor = input.id;
      row.querySelector(`[data-segment-${field}-error]`).id = `${input.id}-error`;
    }
    segmentList.append(row);
    syncSegmentLabels();
    if (focus) row.querySelector("[data-segment-name]").focus();
  }

  function readDate(id, errors) {
    const field = byId(id);
    const date = logic.parseDate(field.value);
    const message = date === null ? "유효한 날짜를 입력하세요." : "";
    setError([field], byId(`${id}-error`), message);
    if (message) errors.push(field);
    return date;
  }

  function readClock(prefix, errors) {
    const hour = byId(`${prefix}-hour`);
    const minute = byId(`${prefix}-minute`);
    const value = logic.parseClock(hour.value.trim(), minute.value.trim());
    const message = value === null ? "시는 00–23, 분은 00–59로 입력하세요." : "";
    setError([hour, minute], byId(`${prefix}-clock-error`), message);
    if (message) errors.push(logic.parseClock(hour.value.trim(), "00") === null ? hour : minute);
    return value;
  }

  function readDuration(field, error, errors, emptyMessage = "소요시간을 입력하세요.") {
    const value = logic.parseMinutes(field.value);
    const message = value !== null ? "" : field.value.trim() ? "0 이상의 정수로 입력하세요." : emptyMessage;
    setError([field], error, message);
    if (message) errors.push(field);
    return value;
  }

  function readCondition(errors) {
    const trainClock = readClock("train", errors);
    const segments = [...segmentList.children].map((row) => {
      const nameInput = row.querySelector("[data-segment-name]");
      const name = nameInput.value.trim();
      const message = name ? "" : "구간 이름을 입력하세요.";
      setError([nameInput], row.querySelector("[data-segment-name-error]"), message);
      if (message) errors.push(nameInput);
      const duration = readDuration(row.querySelector("[data-segment-minutes]"), row.querySelector("[data-segment-minutes-error]"), errors);
      return { name, minutes: duration };
    });
    const settings = {};
    for (const id of durationFields) {
      const emptyMessage = id === "station" ? "역내 이동시간을 입력하세요. 역 안 이동이 없으면 0분을 입력하세요." : "시간을 입력하세요.";
      settings[id] = readDuration(byId(id), byId(`${id}-error`), errors, emptyMessage);
    }
    return { trainClock, origin: byId("origin").value.trim(), stationName: byId("station-name").value.trim(), segments, ...settings };
  }

  function timeStamp(stamp, referenceYear) {
    const { year, month, day, time } = logic.dateTimeParts(stamp);
    const date = `${year !== referenceYear ? `${year}년 ` : ""}${month}월 ${day}일`;
    const node = element("time", "time-stamp");
    node.dateTime = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${time}:00+09:00`;
    node.append(element("span", "date-part", date), document.createTextNode(" "), element("span", "clock-value", time));
    return node;
  }

  function slackText(slack) {
    if (slack < 0) return `열차 출발 ${minutes(-slack)} 후 도착`;
    return slack === 0 ? "열차 출발 시각과 동일" : minutes(slack);
  }

  function statusBadge(risk) {
    const badge = element("span", `badge ${risk}`);
    const symbol = element("span", "status-symbol", statusSymbols[risk]);
    symbol.setAttribute("aria-hidden", "true");
    badge.append(symbol, document.createTextNode(statusLabels[risk]));
    return badge;
  }

  function decisionReason(result, buffer) {
    if (result.slack < 0) return `열차 출발 ${minutes(-result.slack)} 후에 승강장에 도착해요.`;
    if (result.slack === 0) return "열차 출발 시각과 같은 분에 승강장에 도착해요.";
    if (result.risk === "caution") return `${minutes(result.slack)} 남았어요. 목표 여유까지 ${minutes(buffer - result.slack)} 부족해요.`;
    if (buffer === 0) return `${minutes(result.slack)} 남았어요. 열차 출발 전에 승강장에 도착해요.`;
    return `${minutes(result.slack)} 남았어요. 목표 여유 ${minutes(buffer)}을 확보했어요.`;
  }

  function resultReferenceYear(conditions, result) {
    const year = logic.dateTimeParts(conditions.departure).year;
    const stayInYear = [conditions.train, result.arrival, result.recommendation].every((stamp) => logic.dateTimeParts(stamp).year === year);
    return stayInYear ? year : null;
  }

  function renderResult(result, conditions) {
    const year = resultReferenceYear(conditions, result);
    byId("result-placeholder").hidden = true;
    byId("result-content").hidden = false;
    byId("decision").className = `decision ${result.risk}`;
    byId("result-badge").replaceChildren(statusBadge(result.risk));
    byId("result-possibility").textContent = `시간 기준 탑승 ${result.possible ? "가능" : "불가"}`;
    byId("result-reason").textContent = decisionReason(result, conditions.buffer);
    byId("result-context").replaceChildren("목표 열차 출발 ", timeStamp(conditions.train, year), ` · 목표 여유 ${minutes(conditions.buffer)}`);
    byId("recommended-time").replaceChildren(timeStamp(result.recommendation, year));
    byId("arrival-time").replaceChildren(timeStamp(result.arrival, year));
    const difference = conditions.departure - result.recommendation;
    byId("recommendation-note").textContent = difference > 0
      ? `권장 시각에 맞추려면 계획보다 ${minutes(difference)} 일찍 출발하세요.`
      : "출발지에서 이 시각까지 출발하세요.";
    const slack = result.slack > 0 ? element("span", "slack-number", slackText(result.slack)) : slackText(result.slack);
    byId("slack-time").replaceChildren(slack);
    byId("duration").textContent = minutes(result.duration);
    const details = [
      ["기본 이동", result.basic], ["중간 환승", conditions.transfer], ["승차역 내 이동", conditions.station],
      ["추가 예상 지연", conditions.delay], ["예상 총 소요시간", result.duration],
    ];
    byId("breakdown-list").replaceChildren(...details.map(([label, amount]) => {
      const row = element("div");
      row.append(element("dt", "", label), element("dd", "", minutes(amount)));
      return row;
    }));
    byId("breakdown").open = false;
  }

  function showResultPlaceholder(state) {
    const messages = {
      blank: "이동 조건을 입력하면 탑승 예상 결과가 표시됩니다.",
      dirty: "이동 조건이 바뀌었어요. 다시 계산해 주세요.",
      error: "결과 날짜가 계산 범위를 벗어났어요. 입력한 날짜와 소요시간을 확인해 주세요.",
    };
    clearTimeout(announcementTimer);
    byId("scenario-announcement").textContent = "";
    byId("result-content").hidden = true;
    byId("result-placeholder").hidden = false;
    byId("result-placeholder").firstElementChild.dataset.state = state;
    byId("result-message").textContent = messages[state];
    scenarioView.hidden = true;
    byId("scenario-placeholder").hidden = false;
    byId("scenario-placeholder").textContent = state === "blank"
      ? "탑승 가능성을 계산하면 기본 조건과 두 가지 지연 대안을 비교할 수 있어요."
      : "다시 계산한 후 지연 대안을 비교할 수 있어요.";
  }

  function markDirty() {
    if (!baseline) return;
    baseline = null;
    byId("result-source").textContent = manualResultSource;
    byId("calculate").textContent = "다시 계산";
    showResultPlaceholder("dirty");
  }

  function scenarioDelayField(label, index, value) {
    if (index === -1) return { node: element("span", "scenario-delay-value", minutes(value)) };
    const field = element("div", "field");
    const input = element("input");
    input.type = "text";
    input.inputMode = "numeric";
    input.value = value;
    input.id = `scenario-delay-${index}`;
    input.setAttribute("aria-label", `${label} 총 추가 지연시간`);
    input.setAttribute("aria-describedby", "scenario-help minute-unit");
    const control = element("div", "unit-control");
    const unit = element("span", "", "분");
    unit.setAttribute("aria-hidden", "true");
    control.append(input, unit);
    const error = element("p", "field-error");
    error.id = `${input.id}-error`;
    error.hidden = true;
    field.append(control, error);
    return { node: field, input, error };
  }

  function renderScenarioValues(cells, result) {
    if (!result) {
      Object.values(cells).forEach((cell) => { cell.textContent = "—"; });
      return;
    }
    const year = resultReferenceYear(baseline.conditions, result);
    cells.arrival.replaceChildren(timeStamp(result.arrival, year));
    cells.slack.textContent = slackText(result.slack);
    const availability = result.possible ? "가능" : "불가";
    cells.possible.textContent = cells.possible.tagName === "TD" ? availability : `탑승 ${availability}`;
    cells.risk.replaceChildren(statusBadge(result.risk));
    cells.recommendation.replaceChildren(timeStamp(result.recommendation, year));
  }

  function updateAlternative(index, control, cells, announce) {
    const value = logic.parseMinutes(control.input.value);
    const result = value === null ? null : logic.calculate({ ...baseline.conditions, delay: value });
    const message = value === null ? "0 이상의 정수를 입력하세요."
      : result === null ? "계산 범위를 벗어났어요. 지연시간을 줄여 주세요." : "";
    setError([control.input], control.error, message);
    renderScenarioValues(cells, result);
    if (!announce) return;
    clearTimeout(announcementTimer);
    byId("scenario-announcement").textContent = "";
    if (result) {
      announcementTimer = setTimeout(() => {
        byId("scenario-announcement").textContent = `대안 ${index + 1}, ${statusLabels[result.risk]}, 시간 기준 탑승 ${result.possible ? "가능" : "불가"}`;
      }, 450);
    }
  }

  function createScenarioTable() {
    const table = element("table", "scenario-table");
    table.setAttribute("aria-labelledby", "scenario-title");
    const head = table.createTHead().insertRow();
    const columns = [["condition", "조건", 12], ["delay", "총 추가 지연시간", 15], ["arrival", "승강장 도착 예상", 17],
      ["slack", "남은 여유", 17], ["possible", "탑승 가능 여부", 12], ["risk", "위험도", 11], ["recommendation", "권장 출발", 16]];
    const widths = element("colgroup");
    for (const [key, label, width] of columns) {
      const column = element("col");
      column.style.width = `${width}%`;
      widths.append(column);
      const title = element("th", ["delay", "slack"].includes(key) ? "scenario-number" : "", label);
      title.scope = "col";
      head.append(title);
    }
    table.prepend(widths);
    const body = table.createTBody();
    return { node: table, body };
  }

  function appendScenarioRow(container, label, index, delay) {
    const control = scenarioDelayField(label, index, delay);
    const cells = {};
    if (container.body) {
      const row = container.body.insertRow();
      row.classList.toggle("is-baseline", index === -1);
      const header = element("th", "", label);
      header.scope = "row";
      row.append(header);
      const delayCell = row.insertCell();
      delayCell.className = "scenario-number";
      delayCell.append(control.node);
      for (const [key] of scenarioMetrics) {
        cells[key] = row.insertCell();
        if (key === "slack") cells[key].className = "scenario-number";
      }
    } else {
      const card = element("article", `scenario-card${index === -1 ? " is-baseline" : ""}`);
      const header = element("div", "scenario-card-header");
      const status = element("div", "scenario-card-status");
      cells.risk = element("span");
      cells.possible = element("span");
      status.append(cells.risk, cells.possible);
      header.append(element("h3", "", label), status);
      const delayGroup = element("div", "field");
      const delayLabel = element(control.input ? "label" : "span", "scenario-delay-label", "총 추가 지연시간");
      if (control.input) delayLabel.htmlFor = control.input.id;
      delayGroup.append(delayLabel, control.node);
      const metrics = element("dl");
      for (const [key, title] of scenarioMetrics.filter(([key]) => key !== "risk" && key !== "possible")) {
        const metric = element("div");
        cells[key] = element("dd");
        metric.append(element("dt", "", title), cells[key]);
        metrics.append(metric);
      }
      card.append(header, delayGroup, metrics);
      container.node.append(card);
    }
    if (index === -1) {
      renderScenarioValues(cells, baseline.result);
    } else {
      control.input.addEventListener("input", () => {
        alternatives[index].value = control.input.value;
        alternatives[index].edited = true;
        updateAlternative(index, control, cells, true);
      });
      updateAlternative(index, control, cells, false);
    }
  }

  function renderScenarios() {
    if (!baseline) return;
    const focusedId = scenarioView.contains(document.activeElement) ? document.activeElement.id : "";
    const container = wideLayout.matches ? createScenarioTable() : { node: element("div", "scenario-grid") };
    appendScenarioRow(container, "기본 조건", -1, baseline.conditions.delay);
    alternatives.forEach(({ value }, index) => appendScenarioRow(container, `대안 ${index + 1}`, index, value));
    scenarioView.replaceChildren(container.node);
    scenarioView.hidden = false;
    byId("scenario-placeholder").hidden = true;
    if (focusedId) byId(focusedId)?.focus({ preventScroll: true });
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const errors = [];
    const departureDay = readDate("departure-date", errors);
    const departureClock = readClock("departure", errors);
    const trainDay = readDate("train-date", errors);
    const condition = readCondition(errors);
    if (errors.length) {
      errors[0].focus();
      return;
    }
    const conditions = { ...condition, departure: departureDay + departureClock, train: trainDay + condition.trainClock };
    const result = logic.calculate(conditions);
    if (!result) {
      baseline = null;
      showResultPlaceholder("error");
    } else {
      baseline = { conditions, result };
      for (const alternative of alternatives) {
        if (!alternative.edited) alternative.value = String(conditions.delay + alternative.extra);
      }
      byId("calculate").textContent = "탑승 가능성 계산";
      renderResult(result, conditions);
      renderScenarios();
    }
    byId("result-title").focus();
  });

  form.addEventListener("input", (event) => {
    const field = event.target;
    if (field.dataset.errorId) {
      const related = [...form.elements].filter((input) => input.dataset.errorId === field.dataset.errorId);
      setError(related, byId(field.dataset.errorId), "");
    }
    if (field.matches("[data-segment-name]")) syncSegmentLabels();
    markDirty();
  });

  form.addEventListener("focusout", (event) => {
    const field = event.target;
    if (!field.matches(".clock-part")) return;
    const value = field.value.trim();
    const valid = field.id.endsWith("hour") ? logic.parseClock(value, "00") : logic.parseClock("00", value);
    if (valid !== null) field.value = value.padStart(2, "0");
  });

  byId("add-segment").addEventListener("click", () => {
    addSegment({}, true);
    markDirty();
  });

  byId("load-example").addEventListener("click", () => {
    const dateFormat = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" });
    const parts = Object.fromEntries(dateFormat.formatToParts().map(({ type, value }) => [type, value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;

    applyCondition({
      trainClock: 8 * 60,
      origin: "집",
      stationName: "서울역",
      segments: [
        { name: "첫 정류장까지 도보", minutes: 4 },
        { name: "첫 버스 대기와 이동", minutes: 13 },
        { name: "지하철 차내 이동", minutes: 13 },
        { name: "승차역 진입점까지 도보", minutes: 5 },
      ],
      transfer: 5,
      station: 8,
      delay: 4,
      buffer: 10,
    });
    byId("departure-date").value = date;
    byId("departure-hour").value = "07";
    byId("departure-minute").value = "00";
    byId("train-date").value = date;
    byId("result-source").textContent = "예시 데이터 기준 · 입력값과 지연시간을 바꿔 보세요.";
    form.requestSubmit();
  });

  segmentList.addEventListener("click", (event) => {
    const button = event.target.closest(".segment-remove");
    if (!button || segmentList.children.length === 1) return;
    const row = button.closest("li");
    const neighbor = row.nextElementSibling || row.previousElementSibling;
    row.remove();
    syncSegmentLabels();
    neighbor.querySelector("[data-segment-name]").focus();
    markDirty();
  });

  byId("breakdown").addEventListener("toggle", (event) => {
    byId("breakdown-toggle-label").textContent = event.currentTarget.open ? "소요시간 내역 접기" : "소요시간 내역 보기";
  });
  wideLayout.addEventListener("change", renderScenarios);

  function validEntry(entry) {
    if (!entry || typeof entry.name !== "string" || !entry.name.trim() || !Number.isFinite(entry.savedAt)) return false;
    const condition = entry.condition;
    if (!condition || typeof condition.origin !== "string" || typeof condition.stationName !== "string"
      || !Number.isInteger(condition.trainClock) || condition.trainClock < 0 || condition.trainClock > 1439) return false;
    const validNumber = (amount) => Number.isSafeInteger(amount) && amount >= 0;
    return durationFields.every((id) => validNumber(condition[id])) && Array.isArray(condition.segments) && condition.segments.length > 0
      && condition.segments.every((segment) => segment && typeof segment.name === "string" && segment.name.trim() && validNumber(segment.minutes));
  }

  function readSavedEntry(key) {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    try {
      const entry = JSON.parse(raw);
      return validEntry(entry) ? { ...entry, key } : null;
    } catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }

  function listSaved() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(storagePrefix)) keys.push(key);
    }
    return keys.map(readSavedEntry).filter(Boolean).sort((first, second) => second.savedAt - first.savedAt);
  }

  function savedButton(label, action, name) {
    const button = element("button", "button button-secondary", label);
    button.type = "button";
    button.setAttribute("aria-label", `${name} ${label}`);
    button.addEventListener("click", action);
    return button;
  }

  function renderSavedList() {
    const list = byId("saved-list");
    list.replaceChildren();
    byId("saved-empty").hidden = true;
    try {
      const entries = listSaved();
      byId("saved-empty").hidden = entries.length > 0;
      for (const entry of entries) {
        const item = element("li", "saved-item");
        const actions = element("div", "saved-actions");
        const route = [entry.condition.origin, entry.condition.stationName].filter(Boolean).join(" → ");
        const time = `목표 열차 ${logic.formatClock(entry.condition.trainClock)}`;
        item.append(element("h3", "", entry.name), element("p", "", route ? `${route} · ${time}` : time));
        actions.append(savedButton("불러오기", () => loadSaved(entry.key), entry.name),
          savedButton("덮어쓰기", () => openEditor(entry), entry.name),
          savedButton("삭제", () => openDelete(entry), entry.name));
        item.append(actions);
        list.append(item);
      }
    } catch {
      showNotice(byId("saved-message"), "이 브라우저에서 저장한 이동 조건에 접근할 수 없어요. 계산과 지연 비교는 계속할 수 있어요.", true);
    }
  }

  function dialogMode(mode) {
    byId("saved-list-panel").hidden = mode !== "list";
    savedEditor.hidden = mode !== "editor";
    byId("delete-panel").hidden = mode !== "delete";
    showNotice(byId("saved-message"), "");
  }

  function showSavedList(message = "") {
    dialogMode("list");
    byId("saved-title").textContent = "저장한 이동 조건";
    showNotice(byId("saved-message"), message);
    renderSavedList();
    byId("saved-title").focus();
  }

  function openEditor(existing = null) {
    const errors = [];
    const condition = readCondition(errors);
    if (errors.length) {
      if (dialog.open) {
        dialogReturnFocus = errors[0];
        dialog.close();
      } else errors[0].focus();
      return;
    }
    editorDraft = { key: existing?.key, condition };
    dialogMode("editor");
    byId("saved-title").textContent = existing ? "이동 조건 덮어쓰기" : "이동 조건 저장";
    byId("confirm-save").textContent = existing ? "덮어쓰기" : "저장";
    const nameInput = byId("saved-name");
    nameInput.value = existing?.name ?? "";
    setError([nameInput], byId("saved-name-error"), "");
    if (!dialog.open) {
      dialogReturnFocus = byId("save-current");
      dialog.showModal();
    }
    nameInput.focus();
  }

  function applyCondition(condition) {
    for (const id of ["departure-date", "departure-hour", "departure-minute", "train-date"]) byId(id).value = "";
    const [hour, minute] = logic.formatClock(condition.trainClock).split(":");
    byId("train-hour").value = hour;
    byId("train-minute").value = minute;
    byId("origin").value = condition.origin;
    byId("station-name").value = condition.stationName;
    durationFields.forEach((id) => { byId(id).value = condition[id]; });
    for (const field of [...form.elements].filter((input) => input.dataset.errorId)) {
      setError([field], byId(field.dataset.errorId), "");
    }
    segmentList.replaceChildren();
    condition.segments.forEach((segment) => addSegment(segment));
    baseline = null;
    alternatives = freshAlternatives();
    showResultPlaceholder("blank");
    showNotice(byId("form-message"), "");
    byId("result-source").textContent = manualResultSource;
    byId("calculate").textContent = "탑승 가능성 계산";
  }

  function loadSaved(key) {
    try {
      const entry = readSavedEntry(key);
      if (!entry) {
        showSavedList("이미 삭제되었거나 읽을 수 없는 이동 조건이에요.");
        return;
      }
      const { condition, name } = entry;
      applyCondition(condition);
      showNotice(byId("form-message"), `‘${name}’ 조건을 불러왔어요. 날짜와 계획 출발 시각을 입력해 주세요.`);
      dialogReturnFocus = byId("departure-date");
      dialog.close();
    } catch {
      showNotice(byId("saved-message"), "이동 조건을 불러오지 못했어요. 입력한 조건으로 계산을 계속할 수 있어요.", true);
    }
  }

  function openDelete(entry) {
    pendingDelete = entry;
    dialogMode("delete");
    byId("delete-question").textContent = `‘${entry.name}’ 조건을 삭제할까요?`;
    byId("delete-title").focus();
  }

  byId("show-saved").addEventListener("click", () => {
    dialogReturnFocus = byId("show-saved");
    dialog.showModal();
    showSavedList();
  });
  byId("save-current").addEventListener("click", () => openEditor());
  byId("close-saved").addEventListener("click", () => dialog.close());
  byId("cancel-save").addEventListener("click", () => {
    if (editorDraft.key) showSavedList();
    else dialog.close();
  });
  byId("cancel-delete").addEventListener("click", () => showSavedList());
  dialog.addEventListener("close", () => {
    dialogReturnFocus?.focus();
    dialogReturnFocus = null;
  });

  savedEditor.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = byId("saved-name");
    const name = input.value.trim();
    setError([input], byId("saved-name-error"), name ? "" : "저장 이름을 입력하세요.");
    if (!name) {
      input.focus();
      return;
    }
    try {
      if (editorDraft.key && !readSavedEntry(editorDraft.key)) {
        showSavedList("덮어쓸 조건을 찾을 수 없어요. 이동 조건 저장에서 새 조건을 만들 수 있어요.");
        return;
      }
      const key = editorDraft.key || `${storagePrefix}${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
      const value = { name, condition: editorDraft.condition, savedAt: Date.now() };
      localStorage.setItem(key, JSON.stringify(value));
      showSavedList(`‘${name}’ 조건을 ${editorDraft.key ? "덮어썼어요" : "저장했어요"}.`);
    } catch {
      showNotice(byId("saved-message"), "이동 조건을 저장하지 못했어요. 입력한 조건으로 계산을 계속할 수 있어요.", true);
    }
  });

  byId("confirm-delete").addEventListener("click", () => {
    try {
      localStorage.removeItem(pendingDelete.key);
      showSavedList(`‘${pendingDelete.name}’ 조건을 삭제했어요.`);
    } catch {
      showNotice(byId("saved-message"), "이동 조건을 삭제하지 못했어요. 잠시 후 다시 시도해 주세요.", true);
    }
  });

  window.addEventListener("storage", (event) => {
    if ((event.key === null || event.key.startsWith(storagePrefix)) && dialog.open && !byId("saved-list-panel").hidden) renderSavedList();
  });

  addSegment();
}());

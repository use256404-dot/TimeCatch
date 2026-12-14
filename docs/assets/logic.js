(function () {
  "use strict";

  const minuteMs = 60_000;

  function parseMinutes(value) {
    const text = String(value).trim();
    if (!/^\d+$/.test(text)) return null;
    const amount = Number(text);
    return Number.isSafeInteger(amount) ? amount : null;
  }

  function parseDate(value) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!parts) return null;
    const [, rawYear, rawMonth, rawDay] = parts;
    const [year, month, day] = [rawYear, rawMonth, rawDay].map(Number);
    if (year < 1) return null;

    // Use UTC calendar methods for arithmetic on the entered KST wall-clock values.
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return date.getTime() / minuteMs;
  }

  function parseClock(hour, minute) {
    if (!/^\d{1,2}$/.test(hour) || !/^\d{1,2}$/.test(minute)) return null;
    const hours = Number(hour);
    const minutes = Number(minute);
    return hours <= 23 && minutes <= 59 ? hours * 60 + minutes : null;
  }

  function formatClock(value) {
    return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
  }

  function dateTimeParts(stamp) {
    const date = new Date(stamp * minuteMs);
    const year = date.getUTCFullYear();
    if (!Number.isInteger(year) || year < 1 || year > 9999) return null;
    const month = date.getUTCMonth() + 1;
    const day = date.getUTCDate();
    const time = formatClock(date.getUTCHours() * 60 + date.getUTCMinutes());
    return { year, month, day, time };
  }

  function calculate({ departure, train, segments, transfer, station, delay, buffer }) {
    const basic = segments.reduce((sum, segment) => sum + segment.minutes, 0);
    const duration = basic + transfer + station + delay;
    const arrival = departure + duration;
    const recommendation = train - duration - Math.max(buffer, 1);
    if (!Number.isSafeInteger(duration) || !dateTimeParts(arrival) || !dateTimeParts(recommendation)) return null;

    const slack = train - arrival;
    const risk = slack <= 0 ? "danger" : slack < buffer ? "caution" : "safe";
    return { basic, duration, arrival, recommendation, slack, risk, possible: slack > 0 };
  }

  const api = { parseMinutes, parseDate, parseClock, formatClock, dateTimeParts, calculate };
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.TimeCatchLogic = api;
}());

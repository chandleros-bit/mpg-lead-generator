// public/route-view.js
// Pure helpers for Today's Route, shared by the browser and the server. The
// server imports the labels from here (see lib/route.js) so the page and the
// CSV can never disagree about what a status is called.

export const STATUS_LABELS = {
  new: "New",
  talked: "Talked",
  statement_received: "Statement received",
  come_back: "Come back",
  not_a_fit: "Not a fit",
  dnc: "Do not contact",
};

// The buttons on each stop, in the order a visit tends to go.
export const VISIT_BUTTONS = ["talked", "statement_received", "come_back", "not_a_fit", "dnc"];

// What a visit outcome does to the lead's status, for the page's own copy
// when nothing is saved (demo). Mirrors OUTCOMES in lib/desk.js.
export const STATUS_AFTER = {
  talked: "worked",
  statement_received: "worked",
  come_back: "to_call",
  not_a_fit: "worked",
  dnc: "dnc",
};

// An ISO date n days after another, by the calendar, not the clock.
export function addDays(iso, n) {
  const [y, m, d] = String(iso).split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

// The default come-back: a week out, moved off the weekend to Monday.
export function defaultComeBack(today) {
  let day = addDays(today, 7);
  const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
  if (dow === 6) day = addDays(day, 2);
  if (dow === 0) day = addDays(day, 1);
  return day;
}

// "Stops 1 to 10", "Stops 11 to 20". A later link also starts from the stop
// before its first, but the button names the stops it drives you to.
export function linkLabel(link) {
  const first = link.from ? link.from + 1 : link.stops[0];
  return first === link.to ? `Stop ${link.to}` : `Stops ${first} to ${link.to}`;
}

// The status a stop shows after an outcome is logged on it.
export function statusFromOutcome(outcome) {
  return STATUS_LABELS[outcome] ? outcome : "new";
}

// How many of the day's stops have been visited.
export function visitedCount(stops) {
  return (stops || []).filter((s) => s.status && s.status !== "new").length;
}

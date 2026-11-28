// The download uses the same UID and SEQUENCE as the invitation email.
const utc = (time) => new Date(time * 1000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
function text(value) {
  return String(value).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ")
    .replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/[,;]/g, (character) => "\\" + character);
}
const encoder = new TextEncoder();
function fold(line) {
  let result = "", used = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (used + bytes > 75) {
      result += "\r\n ";
      used = 1;
    }
    result += character;
    used += bytes;
  }
  return result;
}
export function appointmentFile(booking) {
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Liz Open Studio//Reservations//EN", "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT", "UID:" + booking.id + "@liz-open-studio",
    "DTSTAMP:" + utc(booking.updated ?? booking.start),
    "SEQUENCE:" + booking.revision, "DTSTART:" + utc(booking.start), "DTEND:" + utc(booking.end),
    "SUMMARY:" + text(booking.serviceTitle || "Face painting with Liz"), "CLASS:PRIVATE",
    "STATUS:" + (booking.status === "cancelled" ? "CANCELLED" : "CONFIRMED"),
  ];
  if (booking.location) lines.push("LOCATION:" + text(booking.location));
  return [...lines, "END:VEVENT", "END:VCALENDAR", ""].map(fold).join("\r\n");
}

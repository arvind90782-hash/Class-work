const IST_TIMEZONE = 'Asia/Kolkata';

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const WEEKDAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/**
 * Returns today's academic date as YYYY-MM-DD in Asia/Kolkata (IST).
 */
export function getTodayIstDate(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

/**
 * Validates a YYYY-MM-DD academic date string.
 */
export function isValidAcademicDate(dateStr: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Shifts a YYYY-MM-DD date string by deltaDays (+1 for next day, -1 for previous day).
 */
export function shiftAcademicDate(dateStr: string, deltaDays: number): string {
  if (!isValidAcademicDate(dateStr)) {
    throw new Error(`Invalid academic date: ${dateStr}`);
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Formats YYYY-MM-DD into readable academic date e.g. "Fri, 21 Nov 2026".
 */
export function formatAcademicDate(
  dateStr: string,
  options: { includeWeekday?: boolean } = {}
): string {
  if (!isValidAcademicDate(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = String(d).padStart(2, '0');
  const month = MONTHS_SHORT[m - 1];
  if (options.includeWeekday) {
    const weekday = WEEKDAYS_SHORT[dt.getUTCDay()];
    return `${weekday}, ${day} ${month} ${y}`;
  }
  return `${day} ${month} ${y}`;
}

/**
 * Formats an ISO UTC timestamp into Asia/Kolkata display string: "21 Nov 2026, 09:45 AM IST".
 */
export function formatIstTimestamp(isoString: string): string {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(dt);
  return `${formatted} IST`;
}

/**
 * Returns a concise relative or date label for recent timestamps in IST.
 */
export function formatIstTimeOnly(isoString: string): string {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return isoString;
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: IST_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(dt);
}

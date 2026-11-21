/**
 * Formats a job/outreach timestamp into clear, human-friendly relative time:
 * - "Just now"
 * - "Today · 12 mins ago"
 * - "Today · 2 hours ago"
 * - "Yesterday · 18 hours ago" / "Yesterday"
 * - "3 days ago"
 * - "2 weeks ago"
 * - "2 months ago"
 */
export function formatRelativePostedTime(
  postedAt?: string | null,
  discoveredAt?: string | null,
  now: Date = new Date()
): string {
  const raw = postedAt || discoveredAt;
  if (!raw) return 'Recently';

  const parsedMs = Date.parse(raw);
  if (!Number.isFinite(parsedMs)) return 'Recently';

  const diffMs = Math.max(0, now.getTime() - parsedMs);
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMs / 3_600_000);
  const diffDays = Math.floor(diffMs / 86_400_000);

  const postedDate = new Date(parsedMs);
  const isSameDay =
    postedDate.getFullYear() === now.getFullYear() &&
    postedDate.getMonth() === now.getMonth() &&
    postedDate.getDate() === now.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    postedDate.getFullYear() === yesterday.getFullYear() &&
    postedDate.getMonth() === yesterday.getMonth() &&
    postedDate.getDate() === yesterday.getDate();

  if (diffMin < 1) {
    return 'Just now';
  }
  if (diffMin < 60) {
    return `Today · ${diffMin} ${diffMin === 1 ? 'min' : 'mins'} ago`;
  }
  if (isSameDay || diffHours < 24) {
    if (isSameDay) {
      return `Today · ${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
    }
    return `Yesterday · ${diffHours} ${diffHours === 1 ? 'hour' : 'hours'} ago`;
  }
  if (isYesterday) {
    return diffHours < 36 ? `Yesterday · ${diffHours} hours ago` : 'Yesterday';
  }
  if (diffDays < 7) {
    return `${diffDays} ${diffDays === 1 ? 'day' : 'days'} ago`;
  }
  if (diffDays < 30) {
    const weeks = Math.max(1, Math.floor(diffDays / 7));
    return `${weeks} ${weeks === 1 ? 'week' : 'weeks'} ago`;
  }
  const months = Math.max(1, Math.floor(diffDays / 30));
  return `${months} ${months === 1 ? 'month' : 'months'} ago`;
}

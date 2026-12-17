export async function api<T = unknown>(url: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(url, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { detail?: string }).detail || `Request failed (${res.status})`);
  }
  return data as T;
}

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null || Number.isNaN(Number(sec))) return "N/A";
  const total = Math.max(0, Number(sec));
  if (total < 60) return `${total.toFixed(1)}s`;
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = Math.floor(total % 60);
  if (hrs > 0) {
    return `${hrs}h ${String(mins).padStart(2, "0")}m ${String(secs).padStart(2, "0")}s`;
  }
  return `${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}

export function formatSpeed(bps: number | null | undefined): string {
  const v = Number(bps || 0);
  if (v <= 0) return "0 KB/s";
  if (v < 1024 ** 2) return `${(v / 1024).toFixed(0)} KB/s`;
  return `${(v / 1024 ** 2).toFixed(1)} MB/s`;
}

export function formatDateTimeStamp(date = new Date()): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n: number) => String(n).padStart(2, "0");
  const dd = pad(date.getDate());
  const mon = months[date.getMonth()];
  const yyyy = date.getFullYear();
  const h24 = date.getHours();
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = pad(h24 % 12 || 12);
  const mm = pad(date.getMinutes());
  return `${dd}_${mon}_${yyyy}_${h12}_${mm}_${ampm}`;
}

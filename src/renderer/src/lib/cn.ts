export function cn(...v: (string | false | null | undefined)[]): string {
  return v.filter(Boolean).join(' ')
}

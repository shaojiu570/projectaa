export function getParity(num: number): string {
  return num % 2 === 1 ? '单' : '双';
}

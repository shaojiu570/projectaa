import type { DrawRecord } from '../src/data/types';

/** 确定性伪随机开奖数据（LCG），供单测/一致性使用 */
export function makeData(n: number): DrawRecord[] {
  let s = 123456789 >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const records: DrawRecord[] = [];
  const d = new Date('2024-01-05T12:00:00');
  for (let i = 0; i < n; i++) {
    const normals: number[] = [];
    while (normals.length < 6) {
      const x = 1 + Math.floor(rnd() * 49);
      if (!normals.includes(x)) normals.push(x);
    }
    const special = 1 + Math.floor(rnd() * 49);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    records.push({
      issue: `${yyyy}${String(i + 1).padStart(3, '0')}`,
      date: `${yyyy}-${mm}-${dd}`,
      normals,
      special,
    });
    d.setDate(d.getDate() + 2);
  }
  return records;
}

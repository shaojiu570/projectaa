/**
 * 以「首个数组参数的对象引用」+ 字符串 key 做缓存，
 * 避免对同一份数据 + 同一份配置的昂贵纯计算（预测 / 自动调权）被重复执行。
 *
 * 数据数组被替换为新引用时（DataContext 每次更新都产生新数组）缓存自然失效，
 * 因此不会出现脏缓存；key 需覆盖除 data 外的全部入参。
 */
export function createArrayMemo<D extends object, A extends unknown[], R>(
  fn: (data: D, ...args: A) => R,
  maxKeys = 32,
): (data: D, key: string, ...args: A) => R {
  const cache = new WeakMap<object, Map<string, R>>();
  return (data, key, ...args) => {
    let m = cache.get(data as object);
    if (!m) {
      m = new Map();
      cache.set(data as object, m);
    }
    const hit = m.get(key);
    if (hit !== undefined) return hit;
    const result = fn(data, ...args);
    if (m.size >= maxKeys) m.clear();
    m.set(key, result);
    return result;
  };
}

export function unflatten(obj: Record<string, any>, delimiter = '.') {
  const result: any = {};

  for (const [key, value] of Object.entries(obj)) {
    const parts = key.split(delimiter);
    let curr = result;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i === parts.length - 1) {
        curr[part] = value;
      } else {
        curr[part] ??= {};
        curr = curr[part];
      }
    }
  }

  return result;
}

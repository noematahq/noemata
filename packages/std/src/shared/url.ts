const url = {
  join(...parts: string[]) {
    return parts
      .filter(Boolean)
      .map((part, index) => {
        if (index === 0) return part.replace(/\/+$/, '');
        return part.replace(/^\/+|\/+$/g, '');
      })
      .join('/');
  },
};

export { url };

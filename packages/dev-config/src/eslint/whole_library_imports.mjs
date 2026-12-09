/**
 * Packages whose main entries load every module in Node and Vitest. A measured
 * import took 80 ms for `lodash-es` and 460 ms for `date-fns`.
 *
 * @type {{name: string, message: string}[]}
 */
export const WHOLE_LIBRARY_IMPORTS = [
  {
    name: 'lodash-es',
    message: "Import the function's own module, such as `lodash-es/isEqual.js`.",
  },
  {
    name: 'date-fns',
    message: "Import the function's own module, such as `date-fns/format`.",
  },
];

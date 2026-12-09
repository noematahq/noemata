/** The name that the printer gives the parameter at `position` of a statement's parameter list. */
export function parameterName(position: number): string {
  return `qp${position}`;
}

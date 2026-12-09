import type { ViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import {
  viewMeasureOf,
  type ViewMeasureDefinition,
} from '@noemata/frames-schema/view/measure/measure_node.ts';
import { type ViewScalarNode, ViewMeasureScalarNode } from '../model/view_scalar_node.ts';

/** The authored measure of a measure scalar, or `undefined` for any other scalar. */
export function scalarMeasure(scalar: ViewScalarNode | undefined): ViewMeasure | undefined {
  return scalar !== undefined && scalar instanceof ViewMeasureScalarNode
    ? viewMeasureOf(scalar.measure)
    : undefined;
}

/** The measure payload of a measure scalar, or `undefined` for any other scalar. */
export function scalarMeasureDefinition(
  scalar: ViewScalarNode | undefined,
): ViewMeasureDefinition | undefined {
  return scalar !== undefined && scalar instanceof ViewMeasureScalarNode
    ? scalar.measure.body.measure
    : undefined;
}

/** The counter that the scalar `name` of `scalars` declares, if it is a counter. */
export function counterNamed(
  scalars: ReadonlyMap<string, ViewScalarNode>,
  name: string,
): Extract<ViewMeasure, { counter: unknown }>['counter'] | undefined {
  const measure = scalarMeasure(scalars.get(name));
  return measure !== undefined && 'counter' in measure ? measure.counter : undefined;
}

/** The measure payload of the scalar `name` of `scalars`, if it declares a counter. */
export function counterDefinitionNamed(
  scalars: ReadonlyMap<string, ViewScalarNode>,
  name: string,
): ViewMeasureDefinition | undefined {
  const definition = scalarMeasureDefinition(scalars.get(name));
  return definition !== undefined && 'counter' in definition.definition ? definition : undefined;
}

/** The measure payload of the scalar `name` of `scalars`, if it declares a distribution. */
export function distributionDefinitionNamed(
  scalars: ReadonlyMap<string, ViewScalarNode>,
  name: string,
): ViewMeasureDefinition | undefined {
  const definition = scalarMeasureDefinition(scalars.get(name));
  return definition !== undefined && 'distribution' in definition.definition
    ? definition
    : undefined;
}

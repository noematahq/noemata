import type { GantryRange } from '../config/gantry_config.ts';

/** What a scenario knows about the cell it is resolving for. */
export interface ScenarioContext {
  /** Origin the product under test is served from, e.g. `https://localhost:3000`. */
  origin: string;
  /** The frozen window this cell measures. */
  range: GantryRange;
}

/** URL a product loads to run a scenario. */
export interface ScenarioTarget {
  url: string;
}

/** Resolves a scenario URL from the product origin and fixed time range. */
type ScenarioResolver = (context: ScenarioContext) => ScenarioTarget;

/** Dashboard scenario resolved separately for each product. */
export interface Scenario {
  id: string;
  noemata: ScenarioResolver;
}

import type { ClickHouseAuthenticationKind, GantryProduct } from '../config/gantry_config.ts';

/** Where products reach ClickHouse. gantry always reads from an existing CH. */
export interface ClickHouseTarget {
  host: string;
  httpPort: number;
  nativePort: number;
  database: string;
  authentication: ClickHouseAuthenticationKind;
}

/** Everything a product needs to come up and serve the targets under test. */
export interface ProductContext {
  product: GantryProduct;
  /** Externally-visible h2 port for this product's UI. */
  port: number;
  ch: ClickHouseTarget;
  /** Per-product scratch dir (`<configDir>/.gantry/<product>`). */
  runtimeDir: string;
  log: (message: string) => void;
}

export interface ProductStatus {
  running: boolean;
  detail: string;
}

/** The result of bringing a product up. */
export interface ProductHandle {
  product: GantryProduct;
  /** Origin the product's UI is served from, e.g. `https://localhost:3000`. */
  origin: string;
}

/**
 * A product's full lifecycle. The `PRODUCTS` registry binds one of these per
 * {@link GantryProduct} so the `up`/`down`/`status` commands dispatch by lookup
 * rather than parallel switches. `down`/`status` receive the product's scratch
 * dir (`runtimeDir`), where its generated project or container state lives.
 */
export interface Product {
  up(ctx: ProductContext): Promise<ProductHandle>;
  down(runtimeDir: string): Promise<void>;
  status(runtimeDir: string): Promise<ProductStatus>;
  /**
   * RegExp source matching this product's per-query ClickHouse request URLs,
   * used to count and protocol-check query requests in the network trace.
   */
  readonly queryPathRegex: string;
  /** Port `up` prefers for this product; a free one is picked if it's taken. */
  readonly preferredPort: number;
}

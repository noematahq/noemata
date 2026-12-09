import type { GantryProduct } from '../config/gantry_config.ts';
import { noemataProduct } from './noemata/noemata_product.ts';
import type { Product } from './product.ts';

/**
 * The product lifecycle registry. The `up`/`down`/`status` commands
 * dispatch through this `Record` — a compiler-enforced exhaustive map, so
 * adding a member to {@link GantryProduct} fails to build until its lifecycle
 * lands here.
 */
export const PRODUCTS: Record<GantryProduct, Product> = {
  noemata: noemataProduct,
};

/**
 * Fetches current cloud pricing from Azure, AWS, and GCP APIs and writes
 * the result to packages/integrations/opentelemetry/frames/cloud_pricing.arrow
 * (shipped with the pack) and cloud_pricing.json (at the integration root, for
 * review).
 *
 * - Azure Retail Prices: public REST API, no authentication required.
 * - AWS EC2 Price List: public bulk JSON per region, no authentication required.
 *   Downloads one file per region (50–200 MB each), four at a time.
 *   Inter-zone transfer comes from the AWSDataTransfer offer for us-east-1.
 * - GCP Cloud Billing Catalog: requires `gcloud` authentication.
 *   The script exits with an error when GCP credentials are unavailable.
 *
 * Each fetch adds to the committed price history. A changed price ends the
 * current row, exclusive, and starts a new row, inclusive, on the fetch date.
 *
 * Each provider has one `network` row for traffic between zones of one region.
 * The row price is per GiB.
 *
 * A compute family is an instance family with one memory-to-vCPU ratio: an AWS
 * or Azure family (`c7i`, `Esv5`), or a GCP machine series and class
 * (`e2-highmem`). Frames show no price for a host whose provider, region, and
 * family have no row.
 *
 * Usage:
 *   node apps/dev-cli/scripts/update_cloud_pricing.ts
 *   node apps/dev-cli/scripts/update_cloud_pricing.ts --arrow-only
 *
 * `--arrow-only` fetches nothing and rebuilds the Arrow table from the committed
 * cloud_pricing.json.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  mergePriceHistory,
  priceTableIPC,
  type CurrentPrice,
  type PricingOutput,
} from './cloud_pricing.ts';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const OUTPUT = path.join(ROOT, 'packages/integrations/opentelemetry/cloud_pricing.json');
const OUTPUT_ARROW = path.join(
  ROOT,
  'packages/integrations/opentelemetry/frames/cloud_pricing.arrow',
);

const AZURE_API = 'https://prices.azure.com/api/retail/prices';
const AWS_REGION_INDEX_URL =
  'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/region_index.json';
const AWS_DATA_TRANSFER_URL =
  'https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AWSDataTransfer/current/us-east-1/index.json';
const AWS_BASE_URL = 'https://pricing.us-east-1.amazonaws.com';
const GCP_BILLING_API = 'https://cloudbilling.googleapis.com/v1';

const API_TIMEOUT = 60_000;
const BULK_TIMEOUT = 300_000;
const AWS_CONCURRENCY = 4;

// ─── Types ───────────────────────────────────────────────────────────

interface ProviderPricing {
  label: string;
  compute: Record<string, Record<string, number>>;
  storage: Record<string, Record<string, number>>;
  network: Record<string, Record<string, number>>;
}

interface AzurePriceItem {
  armRegionName: string;
  retailPrice: number;
  meterName: string;
  productName: string;
  skuName: string;
  unitOfMeasure: string;
}

interface AzureResponse {
  Items: AzurePriceItem[];
  NextPageLink: string | null;
}

interface AWSRegionIndex {
  regions: Record<string, { regionCode: string; currentVersionUrl: string }>;
}

interface AWSProduct {
  sku: string;
  productFamily: string;
  attributes: Record<string, string>;
}

interface AWSPriceDimension {
  pricePerUnit: { USD: string };
  unit: string;
}

interface AWSTermOffer {
  priceDimensions: Record<string, AWSPriceDimension>;
}

interface AWSPricingData {
  products: Record<string, AWSProduct>;
  terms: { OnDemand: Record<string, Record<string, AWSTermOffer>> };
}

interface GCPSku {
  description: string;
  category: { resourceFamily: string; resourceGroup: string; usageType: string };
  serviceRegions: string[];
  pricingInfo: Array<{
    pricingExpression: {
      usageUnit: string;
      tieredRates: Array<{
        startUsageAmount: number;
        unitPrice: { currencyCode: string; units: string; nanos: number };
      }>;
    };
  }>;
}

interface GCPSkuResponse {
  skus: GCPSku[];
  nextPageToken?: string;
}

// ─── Utilities ───────────────────────────────────────────────────────

/** Rounds a price to four decimals, the precision of the committed table. */
function roundPrice(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

async function fetchJSON<T>(
  url: string,
  options?: { headers?: Record<string, string>; timeout?: number },
): Promise<T> {
  const res = await fetch(url, {
    headers: options?.headers,
    signal: AbortSignal.timeout(options?.timeout ?? API_TIMEOUT),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}: ${url}`);
  }
  return res.json() as Promise<T>;
}

function log(msg: string): void {
  process.stderr.write(msg);
}

function flattenProvider(name: string, pricing: ProviderPricing): CurrentPrice[] {
  const rows: CurrentPrice[] = [];
  for (const [region, families] of Object.entries(pricing.compute)) {
    for (const [family, price] of Object.entries(families)) {
      rows.push({
        provider: name,
        region,
        category: 'compute',
        family,
        unit: 'vCPU-hour',
        price_usd: price,
      });
    }
  }
  for (const [region, types] of Object.entries(pricing.storage)) {
    for (const [type, price] of Object.entries(types)) {
      rows.push({
        provider: name,
        region,
        category: 'storage',
        family: type,
        unit: 'GB-month',
        price_usd: price,
      });
    }
  }
  for (const [region, families] of Object.entries(pricing.network)) {
    for (const [family, price] of Object.entries(families)) {
      rows.push({
        provider: name,
        region,
        category: 'network',
        family,
        unit: 'GiB',
        price_usd: price,
      });
    }
  }
  return rows;
}

// ─── GCP ─────────────────────────────────────────────────────────────

function getGCPAccessToken(): string {
  try {
    return execFileSync('gcloud', ['auth', 'print-access-token'], {
      encoding: 'utf-8',
      timeout: 30_000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch {
    process.stderr.write(
      'GCP authentication failed. Run `gcloud auth login` or\n' +
        '`gcloud auth application-default login`, then retry.\n',
    );
    process.exit(1);
  }
}

interface GCPService {
  serviceId: string;
  displayName: string;
}

interface GCPServiceListResponse {
  services: GCPService[];
  nextPageToken?: string;
}

async function getGCPComputeServiceId(token: string): Promise<string> {
  let pageToken: string | undefined;
  do {
    const params = new URLSearchParams({ pageSize: '100' });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }
    const page = await fetchJSON<GCPServiceListResponse>(`${GCP_BILLING_API}/services?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const match = page.services.find((s) => s.displayName === 'Compute Engine');
    if (match) {
      return match.serviceId;
    }
    pageToken = page.nextPageToken;
  } while (pageToken);
  throw new Error('Could not find "Compute Engine" in GCP Cloud Billing services');
}

const GCP_MACHINE_RE = /^(E2|N2|N4|C3) Instance (Core|Ram) running in /;
/** GiB of memory per vCPU for each machine class of a series. */
const GCP_MACHINE_CLASSES: Record<string, Record<string, number>> = {
  e2: { standard: 4, highmem: 8, highcpu: 1 },
  n2: { standard: 4, highmem: 8, highcpu: 1 },
  n4: { standard: 4, highmem: 8, highcpu: 2 },
  c3: { standard: 4, highmem: 8, highcpu: 2 },
};
const GCP_NETWORK_REGION = 'us-central1';

async function fetchGCP(token: string): Promise<ProviderPricing> {
  log('  GCP: resolving Compute Engine service ID...\n');
  const serviceId = await getGCPComputeServiceId(token);
  log(`  GCP: service ID ${serviceId}, fetching SKUs...\n`);

  const cores: Record<string, Record<string, number>> = {};
  const ram: Record<string, Record<string, number>> = {};
  const storage: Record<string, Record<string, number>> = {};
  const network: Record<string, Record<string, number>> = {};

  let pageToken: string | undefined;
  let skuCount = 0;

  do {
    const params = new URLSearchParams({ pageSize: '5000' });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const url = `${GCP_BILLING_API}/services/${serviceId}/skus?${params}`;
    const page = await fetchJSON<GCPSkuResponse>(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    for (const sku of page.skus) {
      if (sku.category.usageType !== 'OnDemand') {
        continue;
      }

      const price = extractGCPPrice(sku);
      if (price === null || price <= 0) {
        continue;
      }

      const machine = sku.description.match(GCP_MACHINE_RE);
      if (machine) {
        const target = machine[2] === 'Core' ? cores : ram;
        const family = machine[1].toLowerCase();
        for (const region of sku.serviceRegions) {
          target[region] = { ...target[region], [family]: price };
        }
      } else if (
        sku.description.startsWith('SSD backed PD Capacity') &&
        sku.category.resourceFamily === 'Storage' &&
        !sku.description.includes('Replication') &&
        !sku.description.includes('Snapshot')
      ) {
        for (const region of sku.serviceRegions) {
          if (!storage[region]) {
            storage[region] = {};
          }
          storage[region]['pd-ssd'] = roundPrice(price);
        }
      } else if (
        sku.description === 'Network Inter Zone Data Transfer Out' &&
        sku.category.resourceGroup === 'InterzoneEgress' &&
        sku.serviceRegions.includes(GCP_NETWORK_REGION)
      ) {
        // GCP bills inter-zone traffic once, on egress; ingress is free.
        network[GCP_NETWORK_REGION] = { inter_zone: roundPrice(price) };
      }
    }

    skuCount += page.skus.length;
    pageToken = page.nextPageToken;
  } while (pageToken);

  // Price a vCPU with its class's memory, as the AWS and Azure prices of a
  // 4-vCPU instance divided by four do.
  const compute: Record<string, Record<string, number>> = {};
  for (const [region, series] of Object.entries(cores)) {
    for (const [name, corePrice] of Object.entries(series)) {
      const ramPrice = ram[region]?.[name];
      if (ramPrice === undefined) {
        continue;
      }
      for (const [machineClass, ramGiB] of Object.entries(GCP_MACHINE_CLASSES[name])) {
        compute[region] = {
          ...compute[region],
          [`${name}-${machineClass}`]: roundPrice(corePrice + ramGiB * ramPrice),
        };
      }
    }
  }

  log(
    `  GCP: ${skuCount} SKUs → ${Object.keys(compute).length} compute, ` +
      `${Object.keys(storage).length} storage regions\n`,
  );

  return {
    label: 'GCP',
    compute,
    storage,
    network,
  };
}

function extractGCPPrice(sku: GCPSku): number | null {
  const info = sku.pricingInfo[0];
  if (!info) {
    return null;
  }
  const rates = info.pricingExpression.tieredRates;
  if (!rates.length) {
    return null;
  }
  const rate = rates[0];
  return parseInt(rate.unitPrice.units, 10) + rate.unitPrice.nanos / 1e9;
}

// ─── Azure ───────────────────────────────────────────────────────────

async function fetchAzure(): Promise<ProviderPricing> {
  log('  Azure: fetching VM and storage pricing...\n');

  const compute: Record<string, Record<string, number>> = {};
  const storage: Record<string, Record<string, number>> = {};

  for (const [family, skuName] of [
    ['Dsv5', 'Standard_D4s_v5'],
    ['Dsv4', 'Standard_D4s_v4'],
    ['Esv5', 'Standard_E4s_v5'],
    ['Esv4', 'Standard_E4s_v4'],
    ['Fsv2', 'Standard_F4s_v2'],
  ] as const) {
    const filter = [
      `serviceName eq 'Virtual Machines'`,
      `armSkuName eq '${skuName}'`,
      `priceType eq 'Consumption'`,
    ].join(' and ');

    const items = await fetchAzurePages(filter);
    for (const item of items) {
      if (item.productName.includes('Windows')) {
        continue;
      }
      if (item.skuName.includes('Spot') || item.skuName.includes('Low Priority')) {
        continue;
      }
      if (!item.armRegionName || item.retailPrice <= 0) {
        continue;
      }

      if (!compute[item.armRegionName]) {
        compute[item.armRegionName] = {};
      }
      compute[item.armRegionName][family] = roundPrice(item.retailPrice / 4);
    }
  }

  const ssdFilter = [
    `serviceName eq 'Storage'`,
    `productName eq 'Premium SSD Managed Disks'`,
    `priceType eq 'Consumption'`,
  ].join(' and ');

  const ssdItems = await fetchAzurePages(ssdFilter);
  for (const item of ssdItems) {
    if (item.meterName !== 'P30 LRS Disk') {
      continue;
    }
    if (!item.armRegionName || item.retailPrice <= 0) {
      continue;
    }

    if (!storage[item.armRegionName]) {
      storage[item.armRegionName] = {};
    }
    storage[item.armRegionName]['premium_ssd'] = roundPrice(item.retailPrice / 1024);
  }

  log(
    `  Azure: ${Object.keys(compute).length} compute, ` +
      `${Object.keys(storage).length} storage regions\n`,
  );

  return {
    label: 'Azure',
    compute,
    storage,
    // Hand-entered on 2026-10-28. Azure stopped charging for inter-zone
    // traffic on 2024-05-21
    // (https://azure.microsoft.com/updates/update-on-interavailability-zone-data-transfer-pricing).
    // The Retail Prices API still lists an Inter-Availability Zone meter at
    // $0.01/GB that Azure does not bill.
    network: { eastus: { inter_zone: 0 } },
  };
}

async function fetchAzurePages(filter: string): Promise<AzurePriceItem[]> {
  const items: AzurePriceItem[] = [];
  let url: string | null = `${AZURE_API}?$filter=${encodeURIComponent(filter)}`;

  while (url) {
    const page: AzureResponse = await fetchJSON<AzureResponse>(url);
    items.push(...page.Items);
    url = page.NextPageLink || null;
  }

  return items;
}

// ─── AWS ─────────────────────────────────────────────────────────────

const AWS_INSTANCES: ReadonlyArray<readonly [family: string, instanceType: string, vcpus: number]> =
  [
    ['m7i', 'm7i.xlarge', 4],
    ['m6i', 'm6i.xlarge', 4],
    ['c7i', 'c7i.xlarge', 4],
    ['c6i', 'c6i.xlarge', 4],
    ['r7i', 'r7i.xlarge', 4],
    ['r6i', 'r6i.xlarge', 4],
  ];

async function fetchAWS(): Promise<ProviderPricing> {
  log('  AWS: fetching region index...\n');
  const index = await fetchJSON<AWSRegionIndex>(AWS_REGION_INDEX_URL);

  const regionCodes = Object.keys(index.regions)
    .filter((r) => !r.startsWith('us-gov-') && !r.startsWith('cn-'))
    .sort();

  const compute: Record<string, Record<string, number>> = {};
  const storage: Record<string, Record<string, number>> = {};

  let done = 0;
  const fetchRegion = async (region: string): Promise<void> => {
    const url = `${AWS_BASE_URL}${index.regions[region].currentVersionUrl}`;
    try {
      const data = await fetchJSON<AWSPricingData>(url, { timeout: BULK_TIMEOUT });
      const result = extractAWSRegion(data);

      if (Object.keys(result.compute).length > 0) {
        compute[region] = result.compute;
      }
      if (Object.keys(result.storage).length > 0) {
        storage[region] = result.storage;
      }
    } catch (err) {
      log(`\n  AWS: ${region} FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
    }
    done++;
    log(`\r  AWS: ${done}/${regionCodes.length} regions  `);
  };

  // Each region file is 50–200 MB of JSON, so a few downloads run at once
  // to bound memory.
  const queue = [...regionCodes];
  await Promise.all(
    Array.from({ length: AWS_CONCURRENCY }, async () => {
      for (let region = queue.shift(); region !== undefined; region = queue.shift()) {
        await fetchRegion(region);
      }
    }),
  );

  log(
    `\n  AWS: ${Object.keys(compute).length} compute, ` +
      `${Object.keys(storage).length} storage regions\n`,
  );

  return {
    label: 'AWS',
    compute,
    storage,
    network: { 'us-east-1': { inter_zone: await fetchAWSInterZone() } },
  };
}

/**
 * Returns the us-east-1 price per GiB of traffic between availability zones.
 * AWS lists `DataTransfer-Regional-Bytes` per GB and bills both the sender and
 * receiver, so this function doubles the listed price.
 */
async function fetchAWSInterZone(): Promise<number> {
  log('  AWS: fetching us-east-1 data transfer pricing...\n');
  const data = await fetchJSON<AWSPricingData>(AWS_DATA_TRANSFER_URL);
  const price = findAWSOnDemandPrice(
    data,
    (p) =>
      p.productFamily === 'Data Transfer' &&
      p.attributes.transferType === 'IntraRegion' &&
      p.attributes.usagetype === 'DataTransfer-Regional-Bytes',
  );
  if (price === null) {
    throw new Error(
      'No DataTransfer-Regional-Bytes price in the AWS us-east-1 data transfer offer',
    );
  }
  return roundPrice(price * 2);
}

function extractAWSRegion(data: AWSPricingData): {
  compute: Record<string, number>;
  storage: Record<string, number>;
} {
  const compute: Record<string, number> = {};
  const storage: Record<string, number> = {};

  for (const [family, instanceType, vcpus] of AWS_INSTANCES) {
    const price = findAWSOnDemandPrice(
      data,
      (p) =>
        p.productFamily === 'Compute Instance' &&
        p.attributes.instanceType === instanceType &&
        p.attributes.operatingSystem === 'Linux' &&
        p.attributes.tenancy === 'Shared' &&
        p.attributes.capacitystatus === 'Used' &&
        p.attributes.preInstalledSw === 'NA',
    );
    if (price !== null) {
      compute[family] = roundPrice(price / vcpus);
    }
  }

  const gp3Price = findAWSOnDemandPrice(
    data,
    (p) =>
      p.productFamily === 'Storage' &&
      p.attributes.volumeApiName === 'gp3' &&
      (p.attributes.usagetype?.includes('VolumeUsage.gp3') ?? false),
  );
  if (gp3Price !== null) {
    storage['gp3'] = roundPrice(gp3Price);
  }

  return { compute, storage };
}

function findAWSOnDemandPrice(
  data: AWSPricingData,
  predicate: (product: AWSProduct) => boolean,
): number | null {
  for (const [sku, product] of Object.entries(data.products)) {
    if (!predicate(product)) {
      continue;
    }

    const offers = data.terms.OnDemand[sku];
    if (!offers) {
      continue;
    }

    for (const offer of Object.values(offers)) {
      for (const dim of Object.values(offer.priceDimensions)) {
        const price = parseFloat(dim.pricePerUnit.USD);
        if (price > 0) {
          return price;
        }
      }
    }
  }
  return null;
}

// ─── Validation ──────────────────────────────────────────────────────

function validate(providers: Record<string, ProviderPricing>): void {
  const errors: string[] = [];

  for (const [name, provider] of Object.entries(providers)) {
    const computeCount = Object.keys(provider.compute).length;
    const storageCount = Object.keys(provider.storage).length;

    if (computeCount < 10) {
      errors.push(`${name}: only ${computeCount} compute regions (expected at least 10)`);
    }
    if (storageCount < 10) {
      errors.push(`${name}: only ${storageCount} storage regions (expected at least 10)`);
    }

    for (const [region, families] of Object.entries(provider.compute)) {
      for (const [family, price] of Object.entries(families)) {
        if (typeof price !== 'number' || price <= 0 || !isFinite(price)) {
          errors.push(`${name}.compute.${region}.${family}: invalid price ${price}`);
        }
      }
    }

    for (const [region, types] of Object.entries(provider.storage)) {
      for (const [type, price] of Object.entries(types)) {
        if (typeof price !== 'number' || price <= 0 || !isFinite(price)) {
          errors.push(`${name}.storage.${region}.${type}: invalid price ${price}`);
        }
      }
    }

    const networkPrices = Object.values(provider.network).flatMap((families) =>
      Object.values(families),
    );
    if (
      networkPrices.length !== 1 ||
      networkPrices.some((price) => typeof price !== 'number' || price < 0 || !isFinite(price))
    ) {
      errors.push(`${name}.network: expected one price, found ${networkPrices.join(', ')}`);
    }
  }

  if (errors.length > 0) {
    process.stderr.write('Validation failed:\n');
    for (const err of errors) {
      process.stderr.write(`  ${err}\n`);
    }
    process.exit(1);
  }
}

// ─── Main ────────────────────────────────────────────────────────────

function writeArrow(output: PricingOutput): void {
  writeFileSync(OUTPUT_ARROW, priceTableIPC(output));
}

async function main(): Promise<void> {
  if (process.argv.includes('--arrow-only')) {
    const output = JSON.parse(readFileSync(OUTPUT, 'utf8')) as PricingOutput;
    writeArrow(output);
    log(`Wrote ${output.rows.length} rows to ${path.relative(ROOT, OUTPUT_ARROW)}\n`);
    return;
  }

  log('Updating cloud pricing data...\n');

  const gcpToken = getGCPAccessToken();

  const [gcp, aws, azure] = await Promise.all([fetchGCP(gcpToken), fetchAWS(), fetchAzure()]);

  const providers = { gcp, aws, azure };
  validate(providers);

  const today = new Date().toISOString().slice(0, 10);
  const previous = JSON.parse(readFileSync(OUTPUT, 'utf8')) as PricingOutput;
  const current = Object.entries(providers).flatMap(([name, pricing]) =>
    flattenProvider(name, pricing),
  );
  const rows = mergePriceHistory(previous.rows, current, today);

  const output: PricingOutput = {
    $comment:
      `Last fetched by update_cloud_pricing.ts on ${today}. ` +
      "On-demand compute with the machine type's memory (per vCPU-hour), SSD storage " +
      '(per GB-month), and traffic between zones of one region (per GiB). valid_from is ' +
      'inclusive and valid_until is exclusive; null bounds are open. The Azure network row ' +
      'is hand-entered: Azure stopped charging for inter-zone traffic on 2024-05-21.',
    currency: 'USD',
    providers: Object.fromEntries(
      Object.entries(providers).map(([name, p]) => [name, { label: p.label }]),
    ),
    rows,
  };

  writeFileSync(OUTPUT, JSON.stringify(output, null, 2) + '\n');
  writeArrow(output);

  for (const row of rows.filter((r) => r.valid_from === today)) {
    log(
      `  changed: ${row.provider} ${row.category} ${row.region} ${row.family}: ${row.price_usd}\n`,
    );
  }
  log(`Wrote ${rows.length} rows to ${path.relative(ROOT, OUTPUT)} + .arrow\n`);
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});

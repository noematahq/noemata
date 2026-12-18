# @noemata/demo

## 0.3.2

### Patch Changes

- 37ee0de: The GKE overlay adds the `collector-internal` Service, which exposes the central collector's OTLP/HTTP port inside the VPC. The Service admits traffic from the `noemata-ci` pod range and uses the regional internal address reserved as `collector-internal`.

## 0.3.1

## 0.3.0

## 0.2.1

## 0.2.0

### Minor Changes

- 70988b0: `@noemata/demo@0.2.0` is the first published version. It contains the Kubernetes manifests for the Noemata demo platform, chart values for the OpenTelemetry demo shop, and frames for the shop. `noemata demo start` deploys the copy bundled with the CLI. Its version follows `noemata`.

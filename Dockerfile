# The Noemata self-host image: the CLI and the prebuilt UI, run against a
# ClickHouse you already operate.
#
#   docker build -t noemata .
#   docker run --init -p 127.0.0.1:3210:3210 -v "$PWD/my-project:/project" noemata
#
# The container serves a project directory mounted at /project — the same
# directory `noemata init` produces. It must configure an external ClickHouse
# (`db.clickhouse.external`); nothing in this image starts a database.
#
# The server in this image listens on 0.0.0.0, so a project whose
# `noemata.json` sets no `api.authentication` gets a sign-in page that checks a
# ClickHouse username and password. The image serves plain HTTP: the commands
# here publish the port on the host's loopback address only. Before publishing
# it on another address (`-p 3210:3210`), put a proxy that terminates TLS in
# front of the container and set `api.server.tls: external`, because passwords
# and session cookies otherwise cross the network unencrypted.
#
# Install the integrations' frame packs into the project with the image's
# version before the first start, and again after upgrading the image:
#
#   docker run --rm -v "$PWD/my-project:/project" noemata \
#     integration reinstall --project /project --no-external-edits
#
# `--init` matters for either command below: the CLI runs as PID 1 and needs an
# init process to reap the children it spawns and to pass on SIGTERM, so
# `docker stop` is not a 10s timeout.
#
# For a leaner container, override the command with `server`, which hosts the
# server in the CLI process instead of supervising it as a child — one Node
# process rather than two, ~270 MB → ~140 MB resident:
#
#   docker run --init -p 127.0.0.1:3210:3210 -v "$PWD/my-project:/project" \
#     --restart unless-stopped noemata \
#     server --project /project
#
# It starts only the server, and nothing respawns it — hence the restart policy.

FROM node:24-slim AS build
RUN corepack enable
WORKDIR /src

# Warm the pnpm store from the lockfile, so editing source doesn't re-resolve or
# re-download the dependency tree. `--ignore-pnpmfile` because `.pnpmfile.mjs`
# imports workspace source that this layer deliberately doesn't have; its hook
# only writes tsconfig project references, which fetching doesn't need.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY patches ./patches
RUN pnpm fetch --ignore-pnpmfile

COPY . .
RUN pnpm install --offline --frozen-lockfile

# Produces apps/noemata-cli/.build/dist — the exact tree `npm publish` would
# upload — then packs it, so the image installs the published artifact rather
# than a bespoke arrangement of build output.
RUN pnpm cli:dist \
  && cd apps/noemata-cli/.build/dist \
  && npm pack --pack-destination /tmp

# Resolve the runtime dependency closure in its own stage, so npm's cache and
# the tarball never reach the final image.
FROM node:24-slim AS install
WORKDIR /opt/noemata
COPY --from=build /tmp/noemata-*.tgz ./noemata.tgz
RUN npm install --omit=dev --no-audit --no-fund --loglevel=error ./noemata.tgz \
  && rm noemata.tgz package.json package-lock.json \
  && npm cache clean --force

FROM node:24-slim AS runtime
COPY --from=install /opt/noemata /opt/noemata
ENV PATH="/opt/noemata/node_modules/.bin:${PATH}" \
    NODE_ENV=production \
    NOEMATA_API_SERVER_HOSTNAME=0.0.0.0 \
    NOEMATA_API_SERVER_PORT=3210

# Supplied at run time:
#   NOEMATA_DB_CLICKHOUSE_HOSTS      the ClickHouse endpoint to query
#   NOEMATA_INSTANCE_IDENTITY_USERNAME / NOEMATA_INSTANCE_IDENTITY_PASSWORD
#                                    the ClickHouse account the server connects with
#   NOEMATA_ENCRYPTION_SERVER_KEY           REQUIRED. 64 hex chars (`openssl rand -hex 32`),
#                                    or the mounted project's `.env` from `noemata init`.
#                                    Encrypts the session cookies that carry database
#                                    credentials; the server refuses to start without it,
#                                    because the fallback key is public in the source.
#
# `NOEMATA_*` variables map config keys by replacing `.` with `_`; for example,
# `db.clickhouse.default_database` maps to `NOEMATA_DB_CLICKHOUSE_DEFAULT_DATABASE`.
# Values that parse as JSON are read as JSON, for example
# `NOEMATA_API_AUTHENTICATION='{"sign_in":{"run_as":"instance"}}'`. Variables
# override the mounted project's config.

WORKDIR /project
USER node
EXPOSE 3210

ENTRYPOINT ["noemata"]
# `--no-external-edits` confines every write to /project when `up` configures an
# unconfigured project: the integration install otherwise edits agent config
# under the container's home directory, which is discarded on exit and cannot be
# what the user meant.
CMD ["up", "--prod", "--project", "/project", "--yes", "--no-open", "--no-external-edits"]

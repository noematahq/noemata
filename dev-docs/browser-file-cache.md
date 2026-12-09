# Browser file cache

## Read path

- The existing authenticated startup response supplies `file_cache.scope`. The server derives it from the tenant, namespace, resolved backing store, and server encryption secret. It is stable across users, replicas sharing that secret, restarts, and query-tuning changes. It contains no credentials and is not an authorization token.
- The page includes the authenticated startup response in its bootstrap data (`BootstrapData.auth_context`). The server rewrites the app's page paths to the tenant's routes, as it does for API paths. A page request therefore resolves its session, user and tenant like an API request (`registerPageRoutes`), and the server builds the same response as `/internal/auth/context` (`buildAuthContext`). The browser routes use this response until the user signs in or out, and fetch `/internal/auth/context` after that. `sendPage` streams the page: it sends the shell up to `</body>` immediately, so the browser fetches the scripts the shell references while the server reads the deployment head. The bootstrap `<script>` follows, before `</body>`. The entry module runs after the document is parsed, and therefore after the bootstrap script. Pages are sent uncompressed, because the compressor would hold back the shell until the page ends. They are sent with `Cache-Control: no-store`, and the service worker stores no pages.
- Both browser routes pass the complete authenticated response to `AppProviders`. Descendants read it through `useAuthBootstrap()`; `WorkspaceProvider` takes no cache-specific props.
- `FrameStore` passes the hashes from its existing authorized listing into base and overlay reads. `FileReadOptions.hash` means that revision is acceptable from a content cache. It is optional: unhinted reads always fetch current contents. Other working-directory implementations can ignore the hint.
- The browser's `LayeredWorkingDirectory` reads contents through `FileContents`. Reads that start in the same microtask share one IndexedDB lookup of `(scope, path, hash)`. Each miss is read from the layer that lists the entry, with one `/internal/working_directory/layers/read` call per layer. No metadata cache, metadata endpoint, background refresh, or revision-read protocol is added.
- A read of the current contents (`hash: null`) skips the cache lookup. Every file a layer returns and every file a mutation writes is stored in the cache.
- Only pass hashes obtained from authorized metadata for the current workspace. A scope or a caller-supplied hash does not itself authorize access. The cache does not discover files or provide an offline workspace.

## Storage and lifetime

- IndexedDB retains plaintext contents with a 64 MiB estimated budget across all scopes in the origin. Entries exceeding 4 MiB bypass retention. Browser storage overhead is additional.
- Access metadata is separate from contents. Hits update access time; writes evict least recently accessed entries until the budget is met. Cached contents are hash-verified.
- Storage opening and transactions have bounded waits. Unavailable, failed, corrupt, or evicted storage falls back to HTTP. Persistence writes do not delay readers.
- Workspace teardown aborts pending cache reads and closes IndexedDB. Authentication transitions invalidate existing instances in the current page before requesting deletion of the database; other open connections close through the database version-change event. Browser-profile access exposes retained plaintext; clear site storage to remove it manually.
- Server API request contexts, CLI clients, scheduler caching, and existing metadata refresh behavior are unchanged. The browser opts into the content cache through `WorkspaceProvider`.

## Verification

Run `pnpm test:run layered_working_directory indexed_db_content_cache file_cache_scope frame_store --reporter=dot`.

Measure cold reads, reloads, changed files, deletion, a different scope, and unavailable storage in an isolated Chromium profile. Resolve the listing through HTTP and pass its entries as read hints. Count content requests and files fetched, and compare complete returned contents with the fixture. Report controlled transport-delay measurements separately from deployment latency.

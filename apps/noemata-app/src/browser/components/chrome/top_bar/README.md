# TopBar

The `top_bar` module provides the application's breadcrumb trail and page controls. Pages register breadcrumb, Inspect, and Debug state through depth-aware components.

## Concepts

### Provider

`TopBarProvider` creates the depth-keyed stores for breadcrumbs, Inspect, and Debug. Wrap any subtree that uses `TopBarScope`, `TopBarInspect`, `TopBarDebug`, or `TopBarRenderer` in the provider. The chrome uses one provider.

### Scope

`TopBarScope` registers a breadcrumb at its nesting depth. Depth 0 is the root crumb, depth 1 is the next crumb, and each nested scope adds another crumb. Unmounting a scope removes its crumb.

```tsx
// Depth 0
<TopBarScope label="Frames" href="/frames">
  // Depth 1
  <TopBarScope label="My frame" href="/frames/my-frame">
    {/* renders: Frames > My Frame */}
    <PageContent />
  </TopBarScope>
</TopBarScope>
```

### Page controls

`TopBar` always renders the Inspect and Debug buttons in fixed positions. A page registers their state to enable them:

- `TopBarInspect` takes `active` and `onToggle`. Without a registration the Inspect button is disabled.
- `TopBarDebug` takes `loading`, which overlays a spinner on the Debug button. Without a registration the Debug button is disabled, except while the debug panel is open.

```tsx
<TopBarScope label="My Frame" href="/frames/my-frame">
  <TopBarInspect active={inspect.active} onToggle={inspect.toggle} />
  <TopBarDebug loading={queriesLoading} />
  <PageContent />
</TopBarScope>
```

Registrations use the same depth keys as crumbs. The registration at the greatest depth applies. Unmounting its component removes that registration.

### Renderer

`TopBarRenderer` reads the crumb store and renders the breadcrumb trail on the left side of `TopBar`.

```tsx
<TopBarProvider>
  <TopBarRenderer />
  {children}
</TopBarProvider>
```

## Store behaviour

The stores are depth-keyed `Map<number, T>` structures that:

- Build a stable snapshot array after each mutation.
- Notify all subscribers synchronously after each `set` or `delete`.
- Return a new snapshot reference only when contents change.

The stores provide the snapshots and notifications required by React's `useSyncExternalStore`.

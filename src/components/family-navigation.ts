// All eight /family pages render null. Their shared layout owns the stores,
// and the workspace selects a screen via usePathname and useSearchParams.
// A router.push here could get a different build from the server and turn an
// ordinary tap into a document reload. Keep these transitions in this tab.
// Routes outside this workspace (including Gym) still need a real navigation.
export function showFamilyScreen(
  path: string,
  {
    replace = false,
    scroll = true,
  }: { replace?: boolean; scroll?: boolean } = {},
) {
  const url = new URL(path, location.href);
  if (
    url.origin !== location.origin ||
    !/^\/family(?:\/(?:settings|players|scrabble|history|records|crokinole\/[^/]+))?$/.test(
      url.pathname,
    )
  )
    throw new Error("That screen is outside family games.");

  // Next integrates native history with both hooks. Pass null so it attaches
  // its own routing state and handles Back and Forward normally.
  if (replace) window.history.replaceState(null, "", url);
  else if (url.href !== location.href) window.history.pushState(null, "", url);
  if (scroll) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
}

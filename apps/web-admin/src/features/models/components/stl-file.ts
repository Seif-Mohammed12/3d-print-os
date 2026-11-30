export const MAX_STL_BYTES = 100 * 1024 * 1024;

type NavigatorLike = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>;

/** iPhone, iPod or iPad. iPadOS asks for the desktop site, so it looks like a Mac with touch. */
export function isAppleMobile(nav: NavigatorLike | undefined): boolean {
  if (!nav) {
    return false;
  }
  return (
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1)
  );
}

/**
 * The file input's `accept`. iOS knows no type for STL, so any filter greys out every STL in
 * Files; there the picker stays open and `stlFileError` is the only check.
 */
export function stlAccept(nav: NavigatorLike | undefined): string | undefined {
  return isAppleMobile(nav) ? undefined : '.stl,model/stl';
}

/** Why this file can't be quoted, or null when it can. */
export function stlFileError(file: Pick<File, 'name' | 'size'>): string | null {
  if (!/\.stl$/i.test(file.name)) {
    return 'Only .stl files can be quoted right now.';
  }
  if (file.size > MAX_STL_BYTES) {
    return 'That file is over 100 MB. Try a lighter export.';
  }
  return null;
}

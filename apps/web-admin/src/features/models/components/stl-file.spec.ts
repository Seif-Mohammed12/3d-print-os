import { describe, expect, it } from 'vitest';

import { MAX_STL_BYTES, isAppleMobile, stlAccept, stlFileError } from './stl-file';

const nav = (userAgent: string, platform: string, maxTouchPoints: number) => ({
  userAgent,
  platform,
  maxTouchPoints,
});

const IPHONE = nav(
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'iPhone',
  5,
);
// iPadOS Safari requests the desktop site by default.
const IPAD_AS_MAC = nav(
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'MacIntel',
  5,
);
const MAC = nav(IPAD_AS_MAC.userAgent, 'MacIntel', 0);
const ANDROID = nav(
  'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  'Linux armv81',
  5,
);
const WINDOWS = nav('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', 'Win32', 0);

describe('stlAccept', () => {
  it('leaves the iOS picker unfiltered, so STLs are not greyed out', () => {
    expect(isAppleMobile(IPHONE)).toBe(true);
    expect(isAppleMobile(IPAD_AS_MAC)).toBe(true);
    expect(stlAccept(IPHONE)).toBeUndefined();
    expect(stlAccept(IPAD_AS_MAC)).toBeUndefined();
  });

  it('keeps filtering on desktop and Android', () => {
    for (const device of [MAC, ANDROID, WINDOWS]) {
      expect(isAppleMobile(device)).toBe(false);
      expect(stlAccept(device)).toBe('.stl,model/stl');
    }
    expect(stlAccept(undefined)).toBe('.stl,model/stl');
  });
});

describe('stlFileError', () => {
  it('accepts STL files whatever the case of the extension', () => {
    expect(stlFileError({ name: 'part.stl', size: 1000 })).toBeNull();
    expect(stlFileError({ name: 'PART.STL', size: 1000 })).toBeNull();
  });

  it('rejects other files, such as a photo picked on iOS', () => {
    expect(stlFileError({ name: 'IMG_0042.jpg', size: 1000 })).toBe(
      'Only .stl files can be quoted right now.',
    );
    expect(stlFileError({ name: 'part.stl.zip', size: 1000 })).not.toBeNull();
  });

  it('rejects files over the size limit', () => {
    expect(stlFileError({ name: 'big.stl', size: MAX_STL_BYTES + 1 })).toMatch(/over 100 MB/);
    expect(stlFileError({ name: 'big.stl', size: MAX_STL_BYTES })).toBeNull();
  });
});

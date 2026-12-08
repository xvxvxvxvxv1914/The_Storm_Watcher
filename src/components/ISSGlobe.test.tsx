import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import ISSGlobe from './ISSGlobe';

const mocks = vi.hoisted(() => ({ globeRender: vi.fn(), logError: vi.fn() }));

vi.mock('react-globe.gl', async () => {
  const { createElement, forwardRef } = await import('react');
  return {
    default: forwardRef<unknown, Record<string, unknown>>(function GlobeMock(props, ref) {
      mocks.globeRender(props, ref);
      return createElement('div', { 'data-testid': 'iss-globe' });
    }),
  };
});
vi.mock('../contexts/LanguageContext', () => ({
  useLanguage: () => ({ t: (key: string) => key }),
}));
vi.mock('../utils/logger', () => ({ logError: mocks.logError }));

const props = { globeWidth: 700, auroraData: [], issLat: 12, issLng: 34 };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function allowWebGL() {
  const loseContext = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    getExtension: () => ({ loseContext }),
  } as never);
  return loseContext;
}

beforeEach(() => {
  mocks.globeRender.mockClear();
  mocks.logError.mockClear();
});
afterEach(cleanup);

describe('ISSGlobe capability and texture lifecycle', () => {
  it('shows the fallback without creating a renderer or requesting textures when WebGL2 is unavailable', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const loadTexture = vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync');

    render(<ISSGlobe {...props} />);

    expect(screen.getByText('aurora.globeUnavailable')).toBeInTheDocument();
    expect(mocks.globeRender).not.toHaveBeenCalled();
    expect(loadTexture).not.toHaveBeenCalled();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('also handles a browser that throws while requesting a WebGL2 context', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
      throw new Error('GPU access disabled');
    });

    render(<ISSGlobe {...props} />);

    expect(screen.getByText('aurora.globeUnavailable')).toBeInTheDocument();
    expect(mocks.globeRender).not.toHaveBeenCalled();
  });

  it('keeps the supported globe, uses bundled textures, and releases its material and textures on unmount', async () => {
    const loseContext = allowWebGL();
    const day = new THREE.Texture<HTMLImageElement>();
    const night = new THREE.Texture<HTMLImageElement>();
    const disposeDay = vi.spyOn(day, 'dispose');
    const disposeNight = vi.spyOn(night, 'dispose');
    const loadTexture = vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync')
      .mockResolvedValueOnce(day).mockResolvedValueOnce(night);

    const { unmount } = render(<ISSGlobe {...props} />);
    await act(async () => {});

    expect(screen.getByTestId('iss-globe')).toBeInTheDocument();
    expect(loseContext).toHaveBeenCalledOnce();
    expect(loadTexture.mock.calls.map(([url]) => url)).toEqual([
      '/textures/earth-blue-marble.jpg', '/textures/earth-night.jpg',
    ]);
    const material = mocks.globeRender.mock.lastCall?.[0].globeMaterial as THREE.ShaderMaterial;
    expect(material.uniforms.dayTexture.value).toBe(day);
    expect(material.uniforms.nightTexture.value).toBe(night);
    const disposeMaterial = vi.spyOn(material, 'dispose');

    unmount();

    expect(disposeMaterial).toHaveBeenCalledOnce();
    expect(disposeDay).toHaveBeenCalledOnce();
    expect(disposeNight).toHaveBeenCalledOnce();
  });

  it('disposes late results and ignores texture errors after the globe has unmounted', async () => {
    allowWebGL();
    const dayRequest = deferred<THREE.Texture<HTMLImageElement>>();
    const nightRequest = deferred<THREE.Texture<HTMLImageElement>>();
    vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync')
      .mockReturnValueOnce(dayRequest.promise).mockReturnValueOnce(nightRequest.promise);
    const { unmount } = render(<ISSGlobe {...props} />);
    unmount();

    const day = new THREE.Texture<HTMLImageElement>();
    const disposeDay = vi.spyOn(day, 'dispose');
    await act(async () => {
      dayRequest.resolve(day);
      nightRequest.reject(new Error('late texture failure'));
    });

    expect(disposeDay).toHaveBeenCalledOnce();
    expect(mocks.logError).not.toHaveBeenCalled();
  });

  it('keeps the basic globe usable after a texture failure and disposes a late sibling texture', async () => {
    allowWebGL();
    const dayRequest = deferred<THREE.Texture<HTMLImageElement>>();
    const nightRequest = deferred<THREE.Texture<HTMLImageElement>>();
    vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync')
      .mockReturnValueOnce(dayRequest.promise).mockReturnValueOnce(nightRequest.promise);
    render(<ISSGlobe {...props} />);
    const error = new Error('missing day texture');
    await act(async () => { dayRequest.reject(error); });
    const night = new THREE.Texture<HTMLImageElement>();
    const disposeNight = vi.spyOn(night, 'dispose');
    await act(async () => { nightRequest.resolve(night); });

    expect(screen.getByTestId('iss-globe')).toBeInTheDocument();
    expect(mocks.logError).toHaveBeenCalledExactlyOnceWith('ISSGlobe texture load failed', error);
    expect(disposeNight).toHaveBeenCalledOnce();
  });
});

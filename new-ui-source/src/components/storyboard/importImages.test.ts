import { beforeEach, describe, expect, it, vi } from 'vitest';

const upload = vi.hoisted(() => vi.fn());
const get = vi.hoisted(() => vi.fn());
vi.mock('@/api/adaptAuthoring', () => ({ uploadAsset: upload }));
vi.mock('@/api/client', () => ({ apiClient: { get } }));

import { countInlineImages, externalizeImportedImages } from './importImages';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const card = (data: unknown) => ({ id: 'c', type: 'sbComponent', props: { kind: 'image', title: 'x', data: JSON.stringify(data) } });

beforeEach(() => {
  upload.mockReset();
  get.mockReset();
  upload.mockResolvedValue('asset-1');
  get.mockResolvedValue({ filename: 'pic.png' });
});

describe('externalizeImportedImages (ADAPT-3976)', () => {
  it('replaces an inline image with an uploaded asset link', async () => {
    const blocks = [card({ image: { link: PNG, alt: 'A chart' } })];
    expect(countInlineImages(blocks)).toBe(1);
    const r = await externalizeImportedImages(blocks);
    const img = JSON.parse((r.blocks[0] as { props: { data: string } }).props.data).image;
    expect(img).toMatchObject({ link: 'course/assets/pic.png', assetId: 'asset-1', url: '/api/asset/serve/asset-1.png', external: false, alt: 'A chart' });
    expect(JSON.stringify(r.blocks)).not.toContain('data:image');
    expect(r).toMatchObject({ uploaded: 1, failed: 0 });
    expect(blocks[0].props.data).toContain('data:image'); // input is not mutated
  });

  it('keeps the asset id and preview url for Grouped Content / GMCQ item images (review)', async () => {
    const r = await externalizeImportedImages([
      card({ items: [{ title: 'A', body: '', image: PNG }], options: [{ text: 'x', image: PNG, imageUrl: PNG }] }),
    ]);
    const data = JSON.parse((r.blocks[0] as { props: { data: string } }).props.data);
    expect(data.items[0]).toMatchObject({ image: 'course/assets/pic.png', imageAssetId: 'asset-1', imageUrl: '/api/asset/serve/asset-1.png' });
    expect(data.options[0]).toMatchObject({ image: 'course/assets/pic.png', imageAssetId: 'asset-1', imageUrl: '/api/asset/serve/asset-1.png' });
  });

  it('uploads a repeated picture only once', async () => {
    const r = await externalizeImportedImages([card({ image: { link: PNG, alt: '' } }), card({ image: { link: PNG, alt: '' } })]);
    expect(upload).toHaveBeenCalledTimes(1);
    expect(r.uploaded).toBe(1);
  });

  it('clears a picture that fails to upload instead of saving the huge URI', async () => {
    upload.mockRejectedValue(new Error('nope'));
    const r = await externalizeImportedImages([card({ image: { link: PNG, alt: '' } })]);
    expect(r).toMatchObject({ uploaded: 0, failed: 1 });
    expect(JSON.parse((r.blocks[0] as { props: { data: string } }).props.data).image.link).toBe('');
  });

  it('leaves cards without inline images untouched', async () => {
    const blocks = [card({ image: { link: 'https://x/y.png', alt: '' } })];
    const r = await externalizeImportedImages(blocks);
    expect(upload).not.toHaveBeenCalled();
    expect(r.blocks).toEqual(blocks);
  });
});

// Word/PDF import inlines every picture into the card data as a base64
// `data:image/...` URI. Left there it gets saved with the Storyboard document
// and a handful of pictures pushes the Save request past the server's 5 MB
// JSON limit ("request entity too large") — ADAPT-3976. So once the author
// confirms an import, each inline picture is uploaded to the asset library and
// the card keeps only its small `course/assets/<file>` link, exactly as if the
// picture had been picked from the library.

import { apiClient } from '@/api/client';
import { uploadAsset, type Asset } from '@/api/adaptAuthoring';

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
};

const DATA_IMAGE = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?;base64,/i;

export const isInlineImage = (v: unknown): v is string => typeof v === 'string' && DATA_IMAGE.test(v);

interface Uploaded {
  assetId: string;
  link: string;
  url: string;
}

function dataUrlToFile(dataUrl: string, name: string): File {
  const mime = DATA_IMAGE.exec(dataUrl)![1].toLowerCase();
  const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new File([bytes], `${name}.${EXT_BY_MIME[mime] ?? 'png'}`, { type: mime });
}

async function uploadInline(dataUrl: string, alt: string, n: number): Promise<Uploaded> {
  const file = dataUrlToFile(dataUrl, `imported-image-${n}`);
  // The asset library requires a description, so one is always given.
  const assetId = await uploadAsset(file, alt || file.name, { description: alt || 'Picture imported into the Storyboard' });
  const asset = await apiClient.get<Asset>(`/api/asset/${assetId}`);
  const filename = asset.filename || file.name;
  const ext = filename.includes('.') ? `.${filename.split('.').pop()}` : '';
  return { assetId, link: `course/assets/${filename}`, url: `/api/asset/serve/${assetId}${ext}` };
}

/** Number of inline pictures in a list of blocks (for progress/skip decisions). */
export function countInlineImages(blocks: unknown[]): number {
  let n = 0;
  const walk = (v: unknown) => {
    if (isInlineImage(v)) n += 1;
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  for (const b of blocks) {
    const props = (b as { props?: { data?: string } }).props;
    if (props?.data) {
      try {
        walk(JSON.parse(props.data));
      } catch {
        /* not JSON card data */
      }
    }
    walk((b as { children?: unknown[] }).children);
  }
  return n;
}

export interface ExternalizeResult {
  blocks: unknown[];
  uploaded: number;
  failed: number;
}

/**
 * Replaces every inline image in the cards' `data` with an uploaded asset.
 * One picture failing never stops the others: a failed picture is cleared (so
 * the huge URI is never saved) and counted, so the author can re-add it.
 */
export async function externalizeImportedImages(blocks: unknown[]): Promise<ExternalizeResult> {
  const cache = new Map<string, Promise<Uploaded | null>>();
  let uploaded = 0;
  let failed = 0;
  let counter = 0;

  const upload = (dataUrl: string, alt: string): Promise<Uploaded | null> => {
    let p = cache.get(dataUrl);
    if (!p) {
      counter += 1;
      p = uploadInline(dataUrl, alt, counter).then(
        (u) => {
          uploaded += 1;
          return u;
        },
        (err) => {
          console.warn('[storyboard] could not upload an imported image:', err);
          failed += 1;
          return null;
        }
      );
      cache.set(dataUrl, p);
    }
    return p;
  };

  // Rewrites inline images in place inside one parsed card `data` value.
  const rewrite = async (node: unknown): Promise<void> => {
    if (Array.isArray(node)) {
      for (const item of node) await rewrite(item);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const alt = typeof obj.alt === 'string' ? obj.alt : '';
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (isInlineImage(val)) {
        const up = await upload(val, alt);
        if (!up) {
          obj[key] = '';
        } else if (key === 'link' || key === 'image' || key === 'src') {
          obj[key] = up.link;
          if (key === 'link') {
            obj.assetId = up.assetId;
            obj.url = up.url;
            obj.external = false;
          } else if (key === 'image') {
            // Grouped Content item / GMCQ option picture: generation only links
            // the asset into the course when imageAssetId is present, and the
            // editor previews it through imageUrl.
            obj.imageAssetId = up.assetId;
            obj.imageUrl = up.url;
          } else if ('imageUrl' in obj) {
            obj.imageUrl = up.url;
          }
        } else {
          obj[key] = up.url; // url / imageUrl / preview fields
        }
      } else {
        await rewrite(val);
      }
    }
  };

  const walkBlocks = async (list: unknown[]): Promise<void> => {
    for (const b of list) {
      const block = b as { props?: { data?: string }; children?: unknown[] };
      if (block.props?.data && block.props.data.includes('data:image/')) {
        try {
          const parsed = JSON.parse(block.props.data);
          await rewrite(parsed);
          block.props.data = JSON.stringify(parsed);
        } catch {
          /* leave non-JSON data untouched */
        }
      }
      if (Array.isArray(block.children)) await walkBlocks(block.children);
    }
  };

  const copy = JSON.parse(JSON.stringify(blocks)) as unknown[];
  await walkBlocks(copy);
  return { blocks: copy, uploaded, failed };
}

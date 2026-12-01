export const inputKey = (batchId: string, index: string | number) =>
  `batches/${batchId}/inputs/${index}.heic`;

export const outputKey = (batchId: string, index: string | number) =>
  `batches/${batchId}/outputs/${index}.jpg`;

export const outputFileName = (fileName: string) =>
  fileName.replace(/\.heic$/i, ".jpg");

export const thumbnailKey = (batchId: string, index: string | number) =>
  `batches/${batchId}/thumbnails/${index}.png`;

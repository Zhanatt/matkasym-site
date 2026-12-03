// Convert Google Drive file ID to a thumbnail URL (works for publicly shared files)
export const driveThumb = (fileId, size = 500) =>
  fileId ? `https://drive.google.com/thumbnail?id=${fileId}&sz=w${size}` : '';

// Full view URL
export const driveView = (fileId) =>
  fileId ? `https://drive.google.com/file/d/${fileId}/view` : '';

// Cloudinary — add auto format + quality + width transforms to URL
// Input:  https://res.cloudinary.com/cloud/image/upload/v123/file.jpg
// Output: https://res.cloudinary.com/cloud/image/upload/f_auto,q_auto,w_600/v123/file.jpg
// R2 (media.matkasym.com): ресайза на лету нет, сервер при загрузке готовит
//   …/img/<папка>/<хэш>/full.jpg + w200.webp, w400.webp, w800.webp (server/lib/media.js).
// Берём наименьший готовый размер не меньше запрошенного; больше 800 — сам full.jpg.
const R2_IMG = /\/img\/.+\/full\.jpg$/;
const R2_WIDTHS = [200, 400, 800];
export const isR2Image = (url) => !!url && R2_IMG.test(url.split('?')[0]);

export const cloudinaryOpt = (url, width = 600) => {
  if (isR2Image(url)) {
    const w = R2_WIDTHS.find(x => x >= width);
    return w ? url.replace(/\/full\.jpg$/, `/w${w}.webp`) : url;
  }
  if (!url || !url.includes('cloudinary.com')) return url;
  if (url.includes('/upload/f_auto')) return url; // already optimized
  return url.replace('/upload/', `/upload/f_auto,q_auto,w_${width}/`);
};

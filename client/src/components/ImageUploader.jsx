import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import api from '../api';
import './ImageUploader.css';
import { cloudinaryOpt } from '../utils/drive';

const ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,image/avif';
const MAX_FILES = 10;

// Превью: сначала уменьшенная копия Cloudinary, а если она не открылась
// (Cloudinary перестал отдавать трансформации) — исходный файл по той же ссылке.
function Thumb({ url }) {
  const [src, setSrc] = useState(() => cloudinaryOpt(url, 200));
  useEffect(() => { setSrc(cloudinaryOpt(url, 200)); }, [url]);
  return <img src={src} alt="" onError={() => { if (src !== url) setSrc(url); }} />;
}

export default function ImageUploader({ images = [], onChange }) {
  const inputRef = useRef(null);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState('');

  // Загрузка идёт асинхронно — берём актуальный список фото, а не тот, что был на момент клика
  const latest = useRef(images);
  latest.current = images;

  // Фото кладём в наше хранилище (media.matkasym.com): сервер выдаёт подписанную
  // ссылку, браузер отправляет файл прямо туда. В товар ссылка попадёт при «Сохранить».
  const uploadOne = async (file) => {
    const { data } = await api.post('/admin/product-images/upload-url', { type: file.type, size: file.size });
    await axios.put(data.uploadUrl, file, { headers: { 'Content-Type': file.type } });
    return data.url;
  };

  const onFiles = async (e) => {
    const files = [...(e.target.files || [])].slice(0, MAX_FILES);
    e.target.value = '';
    if (!files.length) return;
    setError('');
    setUploading(files.length);
    const done = [];
    const failed = [];
    for (const f of files) {
      try { done.push(await uploadOne(f)); }
      catch (err) { failed.push(`${f.name}: ${err.response?.data?.error || err.message}`); }
      setUploading(n => n - 1);
    }
    if (done.length) onChange([...latest.current, ...done]);
    if (failed.length) setError(`Не загрузилось: ${failed.join('; ')}`);
  };

  // Крестик убирает фото ТОЛЬКО из формы. Ассет в Cloudinary сносит сервер и только
  // после успешного сохранения товара (PATCH /admin/products/:id).
  // Раньше удаляли здесь же, до сохранения: если форму закрывали не сохранив, файла
  // в Cloudinary уже не было, а ссылка оставалась в товаре — битые фото на сайте и
  // упавшие автопубликации (так потеряли 4 фото у MKS-MS-009, публикация №273).
  const remove = (idx) => {
    onChange(images.filter((_, i) => i !== idx));
  };

  const move = (from, to) => {
    const arr = [...images];
    arr.splice(to, 0, arr.splice(from, 1)[0]);
    onChange(arr);
  };

  return (
    <div className="img-uploader">
      <div className="img-uploader__grid">
        {images.map((url, i) => (
          <div key={url} className="img-uploader__item">
            <Thumb url={url} />
            {i === 0 && <span className="img-uploader__main-badge">Главное</span>}
            <div className="img-uploader__actions">
              {i > 0 && (
                <button type="button" title="Сделать главным" onClick={() => move(i, 0)}>★</button>
              )}
              <button type="button" title="Убрать фото" onClick={() => remove(i)}>✕</button>
            </div>
          </div>
        ))}

        {Array.from({ length: uploading }, (_, i) => (
          <div key={`up-${i}`} className="img-uploader__item">
            <div className="img-uploader__spinner" />
          </div>
        ))}

        <button type="button" className="img-uploader__add" onClick={() => inputRef.current?.click()} disabled={uploading > 0}>
          <span>+</span>
          <span>{uploading > 0 ? 'Загрузка…' : 'Добавить фото'}</span>
        </button>
        <input ref={inputRef} type="file" accept={ACCEPT} multiple hidden onChange={onFiles} />
      </div>

      {error && <p className="img-uploader__error">{error}</p>}
      {images.length > 0 && (
        <p className="img-uploader__hint">Первое фото — главное. Нажми ★ чтобы поменять порядок.</p>
      )}
    </div>
  );
}

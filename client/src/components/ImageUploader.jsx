import './ImageUploader.css';
import { useRef, useState } from 'react';
import { cloudinaryOpt } from '../utils/drive';
import { uploadMedia } from '../api';

// Фото грузятся в R2 через сервер (POST /admin/media): он сам нарежет превью.
// Раньше здесь был виджет Cloudinary — аккаунт отключён 24.11.2026.
export default function ImageUploader({ images = [], onChange, folder = 'products' }) {
  const inputRef = useRef(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const onFiles = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    setError('');
    setBusy(`0 / ${files.length}`);
    try {
      const done = await uploadMedia(files, folder, (n, total) => setBusy(`${n} / ${total}`));
      onChange([...images, ...done.filter(f => f.kind === 'image').map(f => f.url)]);
    } catch (err) {
      setError(err.response?.data?.error || err.message || 'Ошибка загрузки');
    } finally { setBusy(''); }
  };

  // Крестик убирает фото ТОЛЬКО из формы. Файл в хранилище сносит сервер и только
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
            <img src={cloudinaryOpt(url, 200)} alt="" />
            {i === 0 && <span className="img-uploader__main-badge">Главное</span>}
            <div className="img-uploader__actions">
              {i > 0 && (
                <button type="button" title="Сделать главным" onClick={() => move(i, 0)}>★</button>
              )}
              <button type="button" title="Убрать фото" onClick={() => remove(i)}>✕</button>
            </div>
          </div>
        ))}

        <button type="button" className="img-uploader__add" onClick={() => inputRef.current?.click()} disabled={!!busy}>
          <span>{busy ? '…' : '+'}</span>
          <span>{busy ? `Загрузка ${busy}` : 'Добавить фото'}</span>
        </button>
        <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={onFiles} />
      </div>
      {error && <p className="img-uploader__hint" style={{ color: '#d32f2f' }}>Не загрузилось: {error}</p>}

      {images.length > 0 && (
        <p className="img-uploader__hint">Первое фото — главное. Нажми ★ чтобы поменять порядок.</p>
      )}
    </div>
  );
}

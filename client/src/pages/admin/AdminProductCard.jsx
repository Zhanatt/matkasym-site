import { cloudinaryOpt } from '../../utils/drive';
import { signOf } from '../../utils/price';
import OldPrice from '../../components/OldPrice';
import { SupplierBadge, StatusBadge, ProductImageBadges, SizeBadge } from '../../components/ProductBadges';

const NO_PHOTO = '/logos/no-photo.png';

const PRICE_FIELDS = { retail: 'price', wholesale: 'priceWholesale', dealer: 'priceDealer' };
const PRICE_LABELS = { retail: 'Розничная', wholesale: 'Оптовая', dealer: 'Дилерская' };

function getPrice(p, mode) {
  const field = PRICE_FIELDS[mode];
  return field ? p[field] : null;
}

function getStockInfo(product) {
  if (product.stock > 0) {
    return { label: `${product.stock} шт.`, hasStock: true, color: '#2d7a3a', bg: '#e8f5e9' };
  }
  if (product.inTransit && product.inTransitQty > 0) {
    return { label: `Ожидается ${product.inTransitQty} шт`, hasStock: true, color: '#1d4ed8', bg: '#dbeafe' };
  }
  if (product.inTransit) {
    return { label: 'В пути', hasStock: true, color: '#1d4ed8', bg: '#dbeafe' };
  }
  if (product.isOnOrder) {
    return { label: 'Под заказ', hasStock: true, color: '#b45309', bg: '#fef3c7' };
  }
  if (product.inStock) {
    return { label: 'Есть', hasStock: true, color: '#2d7a3a', bg: '#e8f5e9' };
  }
  return { label: 'Нет', hasStock: false, color: '#c00', bg: '#fce8e8' };
}

export default function AdminProductCard({ product, priceMode = 'retail', accent = '#DC1E24', onOpen, viewMode = 'grid' }) {
  const img        = cloudinaryOpt(product.images?.[0] || NO_PHOTO, viewMode === 'list' ? 80 : 400);
  const price      = getPrice(product, priceMode);
  const stockInfo  = getStockInfo(product);
  const hasStock   = stockInfo.hasStock;
  const stockLabel = stockInfo.label;
  const priceLabel = PRICE_LABELS[priceMode] || '';
  const onClick    = () => onOpen(product);

  if (viewMode === 'list') {
    return (
      <div onClick={onClick}
        style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px',
          borderBottom: '1px solid #f0f0f0', background: '#fff', cursor: 'pointer' }}
        onMouseEnter={e => e.currentTarget.style.background = '#f7f6f3'}
        onMouseLeave={e => e.currentTarget.style.background = '#fff'}
      >
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <img src={img} alt={product.name}
            style={{ width: 44, height: 44, objectFit: 'cover', borderRadius: 6 }}
            loading="lazy" onError={e => { e.target.src = NO_PHOTO; }} />
          <div style={{ position: 'absolute', top: -4, right: -4 }}>
            <StatusBadge product={product} compact />
          </div>
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#111', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 4 }}>
            <SupplierBadge product={product} size="small" />
            <span>{product.fullName || product.name}</span>
          </div>
          {product.inTransit
            ? <div style={{ fontSize: 10, color: '#1d4ed8', fontWeight: 700 }}>🚚 В пути</div>
            : product.sku && <div style={{ fontSize: 10, color: '#ccc' }}>{product.sku}</div>}
        </div>
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: 9, color: '#aaa', fontWeight: 500 }}>{priceLabel}</div>
          <div style={{ fontSize: 13, fontWeight: 800, color: accent }}>
            {price > 0 ? `${price.toLocaleString('ru')} ${signOf(product)}` : <OldPrice id={product._id} type={priceMode} otherwise="—" />}
          </div>
        </div>
        <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 5, flexShrink: 0,
          background: stockInfo.bg, color: stockInfo.color }}>
          {stockLabel}
        </div>
      </div>
    );
  }

  return (
    <div onClick={onClick}
      style={{ border: '1px solid #e8e8e8', borderRadius: 12, overflow: 'hidden',
        background: '#fff', boxShadow: '0 1px 4px rgba(0,0,0,.05)',
        cursor: 'pointer', transition: 'box-shadow .15s, transform .15s' }}
      onMouseEnter={e => { e.currentTarget.style.boxShadow = '0 6px 20px rgba(0,0,0,.12)'; e.currentTarget.style.transform = 'translateY(-2px)'; }}
      onMouseLeave={e => { e.currentTarget.style.boxShadow = '0 1px 4px rgba(0,0,0,.05)';  e.currentTarget.style.transform = 'none'; }}
    >
      <div style={{ aspectRatio: '1', overflow: 'hidden', background: '#f7f6f3', position: 'relative' }}>
        <img src={img} alt={product.name}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          loading="lazy" onError={e => { e.target.src = NO_PHOTO; }} />
        <ProductImageBadges product={product} />
        {product.sku && (
          <div style={{ position: 'absolute', bottom: 6, left: 6,
            background: 'rgba(255,255,255,0.92)', borderRadius: 4,
            fontSize: 9, fontWeight: 700, padding: '2px 5px', color: '#555' }}>
            {product.sku}
          </div>
        )}
        {/* Размер (у урн — объём), как в каталоге сета */}
        <div style={{ position: 'absolute', bottom: 6, right: 6 }}>
          <SizeBadge product={product} />
        </div>
      </div>
      <div style={{ padding: '10px 11px' }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: '#111', lineHeight: 1.3,
          display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
          {product.fullName || product.name}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 7 }}>
          <div>
            {product.priceUndefined ? (
              <div style={{ fontSize: 11, color: '#888', fontStyle: 'italic' }}>Цена не определена</div>
            ) : (
              <>
                <div style={{ fontSize: 9, color: '#aaa', fontWeight: 500, lineHeight: 1 }}>{priceLabel}</div>
                <div style={{ fontSize: 13, fontWeight: 800, color: accent, lineHeight: 1.2 }}>
                  {price > 0 ? `${price.toLocaleString('ru')} ${signOf(product)}` : <OldPrice id={product._id} type={priceMode} otherwise="—" />}
                </div>
              </>
            )}
          </div>
          <div style={{ fontSize: 10, fontWeight: 700, padding: '3px 7px', borderRadius: 5,
            background: stockInfo.bg, color: stockInfo.color }}>
            {stockLabel}
          </div>
        </div>
      </div>
    </div>
  );
}

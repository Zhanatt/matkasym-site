// Акция: сверху тонкая старая цена, перечёркнутая красной косой чертой, под ней нынешняя на жёлтой плашке.
// Те же цвета в PDF-каталогах: server/lib/catalogLayout.js, SALE_CSS
export default function SalePrice({ was, now, size = 14 }) {
  return (
    <span style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start', verticalAlign: 'middle' }}>
      <s style={{ position: 'relative', textDecoration: 'none', margin: '2px 4px 0', fontSize: size * 0.86, fontWeight: 400, color: '#5b6572', lineHeight: 1.1, whiteSpace: 'nowrap' }}>
        {was}
        <span style={{ position: 'absolute', left: '-8%', right: '-8%', top: '50%', borderTop: '1.5px solid #e10523', transform: 'rotate(-8deg)' }} />
      </s>
      <span style={{ marginTop: size * 0.28, background: '#ffd500', color: '#1c1c1c', fontSize: size, fontWeight: 800, lineHeight: 1.1, padding: '.22em .5em', borderRadius: 5, whiteSpace: 'nowrap' }}>
        {now}
      </span>
    </span>
  );
}

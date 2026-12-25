// Решения до записи остатков: товары, которые загрузка иначе потеряет молча.
//
// Раньше о переименовании в 1С сайт сообщал уже ПОСЛЕ загрузки — остаток к тому
// времени был нулём. Здесь пары видны в предпросмотре: связал карточку со строкой
// 1С — и остаток, имя и код лягут на неё этой же загрузкой.
//
// Ничего не выбрано — загрузка работает как раньше.

// Что случилось с кодом. Остаток во всех случаях, кроме taken, приходит как раньше —
// не записан только код, и связь по-прежнему держится на названии.
const ISSUE_TEXT = {
  codeChanged: i => `Название то же, а код в 1С другой (на сайте ${i.code}). Если позицию завели заново — примите новый код.`,
  dupName:     () => 'В 1С несколько позиций с таким названием. Выберите, какая из них эта карточка.',
  dupCode:     () => 'Этот код в файле у нескольких строк, по нему связать нельзя. Выберите строку сами.',
  twoCards:    i => `На эту строку 1С претендует ещё карточка «${i.other}»: остаток считается дважды. Выберите, чья она.`,
  zeros:       i => `Код совпал, если не считать нули впереди (на сайте ${i.code}), а название другое. Пока не решите, остаток останется прежним.`,
  loose:       () => 'Название совпало только без учёта пробелов. Подтвердите, что это тот же товар.',
  taken:       i => `Строка 1С уже у карточки «${i.other}», эта осталась без остатка. Возможно, это дубль.`,
};

const btn = (on, color = '#1d4ed8') => ({
  padding: '5px 10px', borderRadius: 7, fontSize: 12, fontWeight: 700, cursor: 'pointer', textAlign: 'left',
  border: `1.5px solid ${on ? color : '#e2e8f0'}`, background: on ? color : '#fff', color: on ? '#fff' : '#475569',
});

function Row({ title, was, note, children, id }) {
  return (
    <div style={{ padding: '9px 12px', borderBottom: '1px solid #f1f5f9' }}>
      {was && was !== title && <div style={{ fontSize: 12, color: '#94a3b8' }}>В 1С было: {was}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        <span style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 700, color: '#111' }}>{title}</span>
        {/* В новой вкладке: уход со страницы закрыл бы предпросмотр */}
        <a href={`/admin/products/${id}`} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: '#64748b', whiteSpace: 'nowrap' }}>Карточка ↗</a>
      </div>
      {note && <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{note}</div>}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 7 }}>{children}</div>
    </div>
  );
}

/**
 * value    — { [id карточки]: { action: 'link', line, name } | { action: 'keep' } }
 * onChange — новое value целиком
 */
export default function StockPreviewDecisions({ data, value, onChange }) {
  const suspects = data.renameSuspects || [];
  const issues   = data.codeIssues || [];
  if (!suspects.length && !issues.length) return null;

  const drop = id => { const { [id]: _, ...rest } = value; return rest; };
  const isLink = (id, line) => value[id]?.action === 'link' && value[id].line === line;
  // Повторное нажатие снимает выбор. Одна строка 1С — одна карточка: у прежней забираем.
  const link = (id, line, name) => {
    if (isLink(id, line)) return onChange(drop(id));
    const rest = Object.fromEntries(Object.entries(value).filter(([k, v]) => k !== id && v.line !== line));
    onChange({ ...rest, [id]: { action: 'link', line, name } });
  };
  const keep = id => onChange(value[id]?.action === 'keep' ? drop(id) : { ...value, [id]: { action: 'keep' } });
  const undecided = suspects.filter(s => !value[s.id]);

  return (
    <>
      {suspects.length > 0 && (
        <>
          <div style={{ padding: '8px 12px', fontSize: 12.5, color: '#9a3412', background: '#fff7ed', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ flex: 1, minWidth: 200 }}>
              <b>Похоже, переименовали в 1С: {suspects.length}.</b> Без решения остаток этой базы станет 0{undecided.length ? ` (осталось решить: ${undecided.length})` : ''}.
            </span>
            {undecided.length > 0 && (
              <button type="button" style={btn(false)}
                onClick={() => onChange({ ...value, ...Object.fromEntries(undecided.map(s => [s.id, { action: 'keep' }])) })}>
                Остальным оставить прежний остаток
              </button>
            )}
          </div>
          {suspects.map(s => (
            <Row key={'s' + s.id} id={s.id} title={s.card} was={s.was}
              note={<>В файле есть: <b>{s.now}</b> · {s.stock} шт.{s.code ? ` · код ${s.code}` : ''} · похоже на {s.score}%{s.alike > 1 && <b> · так же похожи ещё {s.alike - 1}, проверьте размер</b>}</>}>
              <button type="button" style={btn(isLink(s.id, s.line))} onClick={() => link(s.id, s.line, s.now)}>
                Это он, поставить {s.stock} шт.
              </button>
              <button type="button" style={btn(value[s.id]?.action === 'keep', '#b45309')} onClick={() => keep(s.id)}>
                Пока оставить {s.cardStock || 0} шт.
              </button>
            </Row>
          ))}
        </>
      )}

      {issues.length > 0 && (
        <>
          <div style={{ padding: '8px 12px', fontSize: 12.5, color: '#1e3a8a', background: '#eff6ff' }}>
            <b>Код 1С не записан, нужно решение: {issues.length}.</b> Можно отложить: остаток придёт как раньше, по названию.
          </div>
          {issues.map(i => (
            <Row key={'i' + i.kind + i.id} id={i.id} title={i.card} note={ISSUE_TEXT[i.kind]?.(i)}>
              {i.rows.map(r => (
                <button type="button" key={r.line} style={btn(isLink(i.id, r.line))} onClick={() => link(i.id, r.line, r.name)}>
                  {r.name} · код {r.code || '—'} · {r.stock} шт.
                </button>
              ))}
            </Row>
          ))}
        </>
      )}
    </>
  );
}

// Выбор человека → тело запроса на запись
export const decisionsToPayload = value => ({
  links:   Object.entries(value).filter(([, v]) => v.action === 'link').map(([id, v]) => ({ id, line: v.line, name: v.name })),
  keepIds: Object.entries(value).filter(([, v]) => v.action === 'keep').map(([id]) => id),
});

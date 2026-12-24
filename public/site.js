(() => {
  const a = document.querySelector('#arrival'), d = document.querySelector('#departure');
  if (!a) return;
  const bill = document.querySelector('#bill'), days = [...document.querySelectorAll('button.day')];
  const months = [...document.querySelectorAll('.month')], more = document.querySelector('#more');
  const paint = () => days.forEach(b => {
    const x = b.dataset.d, on = x === a.value || (a.value && d.value && x >= a.value && x <= d.value);
    b.classList.toggle('on', !!on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  let asked = 0;
  const price = async () => {
    paint();
    if (!a.value || !d.value) { bill.textContent = 'Pick your dates to see an estimate.'; return; }
    const n = ++asked;
    let q;
    try { q = await (await fetch('/quote?' + new URLSearchParams({arrival: a.value, departure: d.value}))).json(); }
    catch { q = {error: "The estimate didn't load. You can still send your request."}; }
    if (n !== asked) return;
    bill.textContent = '';
    if (q.error) { bill.textContent = q.error; return; }
    const dl = document.createElement('dl');
    [[`Rent, ${q.nights} nights`, q.rent], ['Cleaning', q.cleaning], ['Estimated total, tax included', q.total]].forEach(([k, v], i) => {
      for (const [tag, text] of [['dt', k], ['dd', v]]) {
        const el = document.createElement(tag); el.textContent = text; if (i === 2) el.className = 'sum'; dl.append(el);
      }
    });
    bill.append(dl);
  };
  days.forEach(b => b.addEventListener('click', () => {
    if (!a.value || d.value || b.dataset.d <= a.value) { a.value = b.dataset.d; d.value = ''; } else d.value = b.dataset.d;
    price();
  }));
  a.addEventListener('change', price); d.addEventListener('change', price);
  months.slice(3).forEach(m => m.hidden = true);
  more.hidden = false;
  more.addEventListener('click', () => { months.forEach(m => m.hidden = false); more.hidden = true; });
  price();
})();

const diagram = document.querySelector('.diagram');
const toggle = diagram.querySelector('button');
const answer = diagram.querySelector('.answer');
const message = diagram.querySelector('[aria-live]');

toggle.addEventListener('click', () => {
  const isOff = diagram.classList.toggle('off');
  toggle.setAttribute('aria-pressed', String(!isOff));
  toggle.textContent = isOff ? '担当ブースのピン　OFF' : '担当ブースのピン　ON';
  answer.textContent = isOff ? '選択してください' : 'Bブース';
  message.textContent = isOff
    ? 'どちらも未選択です。担当ブースも選び直します。'
    : '次の回答には「Bブース」が入ります。関心分野は未選択です。';
});

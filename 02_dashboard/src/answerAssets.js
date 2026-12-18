// 試用アンケートはローカルのスタイルだけで表示する。
(() => {
  const surveyId = new URLSearchParams(window.location.search).get('surveyId');
  if (/^carryover_(demo|all|other|basic|off)$/.test(surveyId)) {
    const styles = document.createElement('link');
    styles.rel = 'stylesheet';
    styles.href = 'src/ui/answerCarryoverAssets.css';
    document.head.appendChild(styles);
    return;
  }

  const tailwind = document.createElement('script');
  tailwind.src = 'https://cdn.tailwindcss.com?plugins=forms,container-queries';
  tailwind.async = false;
  document.head.appendChild(tailwind);

  for (const href of [
    'https://fonts.googleapis.com/icon?family=Material+Icons',
    'https://fonts.googleapis.com/css2?display=swap&family=Inter%3Awght%40400%3B500%3B700%3B900&family=Noto+Sans+JP%3Awght%40400%3B500%3B700%3B900',
  ]) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.appendChild(link);
  }
})();

import { translate } from './i18n.js';

const app = document.querySelector('#app');
const announcement = document.querySelector('#announcement');
const navigation = [...document.querySelectorAll('[data-screen]')];
const languageSelect = document.querySelector('#language-select');
const localeKey = 'rs-words:locale';
const sectionSize = 100;
const bookPageSize = 5;
const validScreens = ['home', 'listen', 'quiz', 'typing', 'review'];
const sequenceLabel = '聞き流す（単語と意味）';
const typingSetSize = 5;
const typingRepeatChoices = [2, 3, 5];
const russianKeyboardRows = [
  'ё 1 2 3 4 5 6 7 8 9 0 - =',
  'й ц у к е н г ш щ з х ъ',
  'ф ы в а п р о л д ж э',
  'я ч с м и т ь б ю .',
];
const prepositionRecordings = new Map([
  ['в', './audio/ru-v.mp3'],
  ['к', './audio/ru-k.mp3'],
  ['с', './audio/ru-s.mp3'],
]);

let words = [];
let byId = new Map();
let sections = [];
let demo = false;
let ready = false;
let locale = 'ja';
let translationLanguage = 'en';
let number = new Intl.NumberFormat(locale);
let storageKey;
let selectedSection = 0;
let currentIndex = 0;
let progress = {};
let screen = 'home';
let quiz = null;
let typingSession = null;
let typingSection;
let typingRepetitions = 3;
let typingPromptPending = false;
const typingOffsets = {};
let audioRun = 0;
let audioTimer;
let recording;
let playing = false;
let audioRate = 1;
let readOnTurn = true;
let listenLayout = 'card';
let widgetScript;
let widget;
let widgetId = 0;

const escape = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);
const t = (message, values) => translate(locale, message, values);

function languageTag(value) {
  if (typeof value !== 'string') return undefined;
  try {
    return Intl.getCanonicalLocales(value.trim().replace(/^jp(?=-|$)/i, 'ja'))[0];
  } catch {
    return undefined;
  }
}

function translationFor(entry, legacyKey) {
  if (typeof entry.translation === 'string' && entry.translation.trim()) {
    return { text: entry.translation, lang: translationLanguage };
  }
  const text = entry[legacyKey];
  if (typeof text === 'string' && text.trim()) return { text, lang: 'en' };
  return { text: t(legacyKey === 'meaning' ? '意味がありません' : '訳文がありません'), lang: locale };
}

function updateLanguageUi() {
  number = new Intl.NumberFormat(locale);
  document.documentElement.lang = locale;
  document.title = t('ロシア語単語帳');
  languageSelect.value = locale;
  for (const element of document.querySelectorAll('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n);
  }
  for (const element of document.querySelectorAll('[data-i18n-label]')) {
    element.setAttribute('aria-label', t(element.dataset.i18nLabel));
  }
}

function changeLocale(value) {
  if ((value !== 'ja' && value !== 'en') || value === locale) return;
  const fields = [...app.querySelectorAll('input[type="text"], select')].map(({ id, value }) => [id, value]);
  locale = value;
  try {
    localStorage.setItem(localeKey, locale);
  } catch {
    // Language switching still works when storage is unavailable.
  }
  updateLanguageUi();
  if (ready) {
    render();
    for (const [id, value] of fields) {
      const field = document.getElementById(id);
      if (field) field.value = value;
    }
  } else if (app.getAttribute('aria-busy') === 'false') {
    showDataError();
  }
}

function loadProgress() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (!saved || typeof saved !== 'object') return;
    for (const word of words) {
      const status = saved.progress?.[word.id];
      if (['seen', 'correct', 'missed'].includes(status)) progress[word.id] = status;
    }
    currentIndex = Math.max(0, words.findIndex(({ id }) => id === saved.lastId));
    selectedSection = Math.floor(currentIndex / sectionSize);
    if (typeof saved.readOnTurn === 'boolean') readOnTurn = saved.readOnTurn;
    if (saved.listenLayout === 'book') listenLayout = 'book';
    if (typingRepeatChoices.includes(saved.typingRepetitions)) typingRepetitions = saved.typingRepetitions;
    if (Number.isInteger(saved.typingSection) && sections[saved.typingSection]) typingSection = saved.typingSection;
    for (const [index, section] of sections.entries()) {
      const offset = saved.typingOffsets?.[index];
      if (Number.isInteger(offset) && offset >= 0 && offset <= section.length) typingOffsets[index] = offset;
    }
    restoreTypingSession(saved.typingCheckpoint);
  } catch {
    // Learning still works when storage is unavailable.
  }
}

function restoreTypingSession(checkpoint) {
  const { start, index, repeated } = checkpoint ?? {};
  const source = sections[typingSection];
  if (!source || !Number.isInteger(start) || start < 0 || start >= source.length) return;
  const items = source.slice(start, start + typingSetSize);
  if (!Number.isInteger(index) || index < 0 || index > items.length) return;
  if (!Number.isInteger(repeated) || repeated < 0 || repeated >= typingRepetitions) return;
  if (index > 0 && typingOffsets[typingSection] !== start + index) return;
  if (index === items.length && repeated !== 0) return;
  typingSession = { section: typingSection, repetitions: typingRepetitions, start, items, index, repeated };
}

function saveProgress() {
  const typingCheckpoint = typingSession && {
    start: typingSession.start, index: typingSession.index, repeated: typingSession.repeated,
  };
  try {
    localStorage.setItem(storageKey, JSON.stringify({
      progress, lastId: words[currentIndex].id, readOnTurn, listenLayout, typingSection, typingRepetitions, typingOffsets,
      typingCheckpoint,
    }));
  } catch {
    announcement.textContent = t('このブラウザでは学習履歴を保存できません。');
  }
}

function setStatus(id, status) {
  progress[id] = status;
  saveProgress();
}

function openWord(index) {
  currentIndex = index;
  selectedSection = Math.floor(index / sectionSize);
  progress[words[index].id] ??= 'seen';
  saveProgress();
}

function sectionTitle(index) {
  const section = sections[index];
  const separator = locale === 'ja' ? '〜' : '–';
  return `${number.format(section[0].id)}${separator}${number.format(section.at(-1).id)}`;
}

function rangeLabel(index) {
  return t('{range} 番', { range: sectionTitle(index) });
}

function missedWords() {
  return words.filter(({ id }) => progress[id] === 'missed');
}

function heading(title, subtitle = '') {
  return `<div class="page-heading"><h1 tabindex="-1">${escape(t(title))}</h1>${subtitle ? `<p>${escape(t(subtitle))}</p>` : ''}</div>`;
}

function button(label, action, className = 'secondary', attributes = '') {
  return `<button type="button" class="button ${className}" data-action="${action}" ${attributes}>${escape(t(label))}</button>`;
}

function mascotView({ completion = false, reaction } = {}) {
  const smiling = completion || reaction === 'valid';
  const asset = smiling ? 'mascot-celebrate.webp' : 'manushka.webp';
  const size = smiling ? 480 : 1254;
  const variant = completion ? ' completion-mascot' : reaction !== undefined ? ' typing-mascot' : '';
  return `<div class="mascot${variant}" aria-hidden="true"${reaction ? ` data-reaction="${reaction}"` : ''}>
    <img src="./assets/${asset}" width="${size}" height="${size}" decoding="async" alt="">
  </div>`;
}

function celebrateCompletion() {
  const mascot = app.querySelector('.completion-mascot');
  const image = mascot.querySelector('img');
  const celebrate = () => mascot.classList.add('is-celebrating');
  if (image.complete && image.naturalWidth) celebrate();
  else image.addEventListener('load', celebrate, { once: true });
}

function homeView() {
  const learned = Object.keys(progress).length;
  const total = number.format(words.length);
  const missed = missedWords().length;
  return `${heading('ロシア語を学ぶ', demo ? 'サンプル教材' : '')}
    <div class="hero hero-with-mascot">
      <div class="hero-details">
        <p class="eyebrow">${t('学習の進み具合')}</p>
        <h2>${number.format(learned)} <span class="meta">${t('/ {total} 語', { total })}</span></h2>
        <progress value="${learned}" max="${words.length}" aria-label="${t('全体の学習進捗')}"></progress>
      </div>
      ${mascotView()}
      <div class="actions hero-actions">
        ${button(learned ? '続きから聴く' : '学習を始める', 'resume', 'primary')}
        ${button('今日の5問', 'daily-quiz', 'secondary')}
      </div>
    </div>
    <div class="section-heading"><h2>${t('学習範囲')}</h2>${missed ? `<p>${t('復習する単語 {count} 語', { count: number.format(missed) })}</p>` : ''}</div>
    <div class="section-grid">
      ${sections.map((section, index) => {
        const studied = section.filter(({ id }) => progress[id]).length;
        return `<button type="button" class="section-card" data-action="open-section" data-index="${index}">
          <span class="section-number">${t('セクション {index}', { index: index + 1 })}</span>
          <span class="section-title">${sectionTitle(index)}</span>
          <progress value="${studied}" max="${section.length}" aria-label="${t('セクション {index} の学習進捗', { index: index + 1 })}"></progress>
          <span class="section-summary">${t('{current} / {total} 語', { current: studied, total: section.length })}</span>
        </button>`;
      }).join('')}
    </div>`;
}

function exampleCredit(source, translationTag) {
  if (!source || typeof source !== 'object') return '';
  const credits = new Map(Object.entries(source).map(([tag, credit]) => [languageTag(tag), credit]));
  const links = [];
  for (const [tag, label] of [['ru', '露文'], [translationTag, '訳文']]) {
    const credit = credits.get(tag) ?? credits.get(tag.split('-')[0]);
    if (!credit || !Number.isInteger(credit.id) || credit.id <= 0 || typeof credit.author !== 'string') continue;
    links.push(`<a href="https://tatoeba.org/en/sentences/show/${credit.id}" target="_blank" rel="noopener">${t(label)} ${escape(credit.author)}</a>`);
  }
  if (!links.length) return '';
  return `<p class="meta example-credit">Tatoeba · ${links.join(' · ')} · <a href="https://creativecommons.org/licenses/by/2.0/fr/" target="_blank" rel="noopener">CC BY 2.0 FR</a></p>`;
}

function exampleViews(word, wordIndex) {
  return word.examples.map((example, index) => {
    const { ru, stressed, ipa, short, source } = example;
    const { text, lang } = translationFor(example, 'en');
    const label = short ? ` aria-label="${escape(t('短い例文を聴く'))}"` : '';
    return `<div class="example">
      ${short ? `<h3 class="example-title">${t('短い例文')}</h3>` : ''}
      <p lang="ru">${escape(typeof stressed === 'string' && stressed ? stressed : ru)}</p>
      ${typeof ipa === 'string' && ipa ? `<p class="example-ipa">IPA <span lang="ru-fonipa">[${escape(ipa)}]</span></p>` : ''}
      <p class="meta" lang="${lang}">${escape(text)}</p>
      ${button('例文を聴く', 'speak-example', 'quiet', `data-word-index="${wordIndex}" data-index="${index}"${label}`)}
      ${exampleCredit(source, lang)}
    </div>`;
  }).join('');
}

function audioControls() {
  return `${button(playing ? '停止' : sequenceLabel, 'sequence', 'secondary', 'aria-keyshortcuts="Space"')}
    <div class="control-field">
      <label for="audio-rate">${t('速度')}</label>
      <select id="audio-rate">
        ${[0.75, 1, 1.25, 1.5].map((rate) => `<option value="${rate}"${rate === audioRate ? ' selected' : ''}>${t('{rate} 倍', { rate })}</option>`).join('')}
      </select>
    </div>
    <label class="control-field" for="read-on-turn">
      <input type="checkbox" id="read-on-turn"${readOnTurn ? ' checked' : ''}>
      ${t('ページ送りで発音')}
    </label>`;
}

function cardListenView() {
  const word = words[currentIndex];
  const section = sections[selectedSection];
  const position = currentIndex % sectionSize;
  const meaning = translationFor(word, 'meaning');
  return `<article class="card word-card">
      <p class="eyebrow">No. ${word.id} <span aria-hidden="true">·</span> ${position + 1} / ${section.length}</p>
      <h2 class="word" lang="ru">${escape(word.word)}</h2>
      ${word.pronunciation ? `<p class="meta">[${escape(word.pronunciation)}]</p>` : ''}
      <p lang="${meaning.lang}">${escape(meaning.text)}</p>
      <div class="actions">
        ${button('単語を聴く', 'speak', 'primary')}
        ${button('動画で用例を聴く', 'video', 'secondary', 'aria-expanded="false" aria-controls="youglish-panel"')}
      </div>
      <div id="audio-status" class="meta" role="status"></div>
      ${prepositionRecordings.has(word.word.toLowerCase()) ? `<a class="meta" href="./audio/ATTRIBUTION.md" target="_blank" rel="noopener">${t('発音音源の出典')}</a>` : ''}
      <div id="youglish-panel" hidden></div>
      <div class="controls">
        ${button('前の語', 'previous', 'secondary', `aria-keyshortcuts="ArrowLeft" ${currentIndex === 0 ? 'disabled' : ''}`)}
        ${button('次の語', 'next', 'secondary', `aria-keyshortcuts="ArrowRight" ${currentIndex === words.length - 1 ? 'disabled' : ''}`)}
        ${audioControls()}
      </div>
      <p class="meta key-hint">${t('スペースで再生・停止 · ← / → で前後の語')}</p>
      ${exampleViews(word, currentIndex)}
    </article>`;
}

function bookPageStart(index) {
  const position = index % sectionSize;
  return index - position % bookPageSize;
}

function listenLayoutView() {
  return `<div class="listen-layout" role="group" aria-label="${t('表示形式')}">
      ${button('単語カード', 'listen-layout', 'secondary', `data-layout="card" aria-pressed="${listenLayout === 'card'}"`)}
      ${button('見開き', 'listen-layout', 'secondary', `data-layout="book" aria-pressed="${listenLayout === 'book'}"`)}
    </div>`;
}

function bookListenView() {
  const start = bookPageStart(currentIndex);
  const end = Math.min(start + bookPageSize, selectedSection * sectionSize + sections[selectedSection].length);
  const page = Math.floor((start % sectionSize) / bookPageSize) + 1;
  const pageCount = Math.ceil(sections[selectedSection].length / bookPageSize);
  const entries = words.slice(start, end).map((word, offset) => {
    const index = start + offset;
    const active = index === currentIndex;
    const meaning = translationFor(word, 'meaning');
    return `<article class="book-entry${active ? ' is-current' : ''}">
      <div class="book-term">
        <button type="button" class="book-headword" data-action="book-word" data-word-index="${index}"
          aria-keyshortcuts="ArrowUp ArrowDown" tabindex="${active ? '0' : '-1'}"${active ? ' aria-current="true"' : ''}>
          <span class="book-number" aria-hidden="true">${number.format(word.id)}</span>
          <span class="book-word" lang="ru">${escape(word.word)}</span>
        </button>
        ${word.pronunciation ? `<p class="meta">[${escape(word.pronunciation)}]</p>` : ''}
        <p class="book-meaning" lang="${meaning.lang}">${escape(meaning.text)}</p>
      </div>
      <div class="book-examples">${exampleViews(word, index)}</div>
    </article>`;
  }).join('');
  return `<div class="book-layout-container">
    <div class="book-layout">
      <div class="book-toolbar">
        ${listenLayoutView()}
        <div class="controls">${audioControls()}</div>
        <div id="audio-status" class="meta" role="status"></div>
        <div class="book-page-controls">
          ${button('前のページ', 'previous', 'secondary', `aria-keyshortcuts="ArrowLeft" ${start === 0 ? 'disabled' : ''}`)}
          <span class="meta">${t('{current} / {total} ページ', { current: number.format(page), total: number.format(pageCount) })}</span>
          ${button('次のページ', 'next', 'secondary', `aria-keyshortcuts="ArrowRight" ${end === words.length ? 'disabled' : ''}`)}
        </div>
        <p class="meta book-keyboard-help">${t('↑ / ↓ で前後の語を発音 · ← / → でページ送り · スペースで聞き流し')}</p>
      </div>
      <div class="book-view">
        <div class="book-column-head"><span>${t('見出し語')}</span><span>${t('例文')}</span></div>
        ${entries}
      </div>
    </div>
  </div>`;
}

function listenView() {
  const content = listenLayout === 'book' ? bookListenView() : `${listenLayoutView()}${cardListenView()}`;
  return `${heading('聴く', t('セクション {index} · {range}', { index: selectedSection + 1, range: sectionTitle(selectedSection) }))}
    ${content}`;
}

function shuffled(items) {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

function startQuiz(source, title, limit = 10) {
  const questions = shuffled(source).slice(0, limit).map((word) => {
    const meaning = translationFor(word, 'meaning');
    const meanings = new Map([[meaning.text, meaning]]);
    for (const candidate of shuffled([...sections[selectedSection], ...words])) {
      const option = translationFor(candidate, 'meaning');
      if (!meanings.has(option.text)) meanings.set(option.text, option);
      if (meanings.size === 4) break;
    }
    return { word, options: shuffled(meanings.values()) };
  });
  quiz = { title, section: selectedSection, questions, index: 0, answers: [] };
  go('quiz');
}

function quizView() {
  if (!quiz) {
    return `${heading('テスト', '範囲を選んで、ロシア語の単語に合う意味を選びます。')}
      <div class="card"><label for="quiz-section">${t('出題範囲')}</label>
      <select id="quiz-section">${sections.map((_, index) =>
        `<option value="${index}"${index === selectedSection ? ' selected' : ''}>${rangeLabel(index)}</option>`).join('')}</select>
      <div class="actions">${button('テストを始める', 'start-quiz', 'primary')}</div></div>`;
  }

  const { questions, index, answers } = quiz;
  const title = quiz.title ? t(quiz.title) : rangeLabel(quiz.section);
  if (index === questions.length) {
    const wrong = answers.filter(({ correct }) => !correct).map(({ id }) => byId.get(id));
    return `${heading('テスト結果', title)}
      <div class="hero hero-with-mascot">
        <div class="hero-details">
          <p class="eyebrow">${t('正解数')}</p>
          <h2>${questions.length - wrong.length} <span class="meta">${t('/ {total} 問', { total: questions.length })}</span></h2>
        </div>
        ${mascotView({ completion: true })}
        <div class="actions hero-actions">
          ${wrong.length ? button('今回の間違いを解き直す', 'retry-quiz', 'primary') : ''}
          ${button('出題範囲を選ぶ', 'reset-quiz', 'secondary')}
        </div>
      </div>
      ${wrong.length ? `<div class="section-heading"><h2>${t('今回の間違い')}</h2></div>${reviewItems(wrong)}` : ''}`;
  }

  const { word, options } = questions[index];
  const meaning = translationFor(word, 'meaning');
  const answer = answers[index];
  return `${heading('テスト', t('{title} · {current} / {total} 問', { title, current: index + 1, total: questions.length }))}
    <article class="card word-card">
      <progress value="${index + Number(Boolean(answer))}" max="${questions.length}" aria-label="${t('テスト進捗')}"></progress>
      <h2 class="word" lang="ru">${escape(word.word)}</h2>
      <div class="option-list">${options.map((option, optionIndex) => {
        const correct = option.text === meaning.text;
        const pickedWrong = !correct && answer?.optionIndex === optionIndex;
        const result = answer && correct ? ' correct' : pickedWrong ? ' incorrect' : '';
        const indication = answer && correct ? '<span> ✓</span>' : pickedWrong ? '<span> ×</span>' : '';
        return `<button type="button" class="option${result}" data-action="answer" data-index="${optionIndex}"${answer ? ' disabled' : ''}>
          <span lang="${option.lang}">${escape(option.text)}</span>${indication}
        </button>`;
      }).join('')}</div>
      ${answer ? `<p class="notice">${answer.correct ? t('正解') : t('正しい意味は {meaning} です。', { meaning: `<span lang="${meaning.lang}">${escape(meaning.text)}</span>` })}</p>
      <div class="actions">${button(index + 1 === questions.length ? '結果を見る' : '次の問題', 'next-question', 'primary')}</div>` : ''}
    </article>`;
}

function reviewItems(items) {
  return `<ul class="review-list">${items.map((word) => {
    const { text, lang } = translationFor(word, 'meaning');
    return `<li class="review-item">
      <div><strong lang="ru">${escape(word.word)}</strong><p class="meta" lang="${lang}">${escape(text)}</p></div>
      ${button('確認する', 'review-word', 'secondary', `data-id="${word.id}"`)}
    </li>`;
  }).join('')}</ul>`;
}

function reviewView() {
  const missed = missedWords();
  return `${heading('復習', missed.length ? t('間違えた単語 {count} 語', { count: number.format(missed.length) }) : '')}
    ${missed.length ? `<div class="actions">${button('間違えた単語をテスト', 'review-quiz', 'primary')}</div>${reviewItems(missed)}`
      : `<div class="card empty-state"><h2>${t('復習する単語はありません')}</h2><p>${t('テストで間違えた単語がここに並びます。')}</p>
      ${button('テストへ', 'quiz-screen', 'primary')}</div>`}`;
}

function typingPrompt({ items, index, repeated, repetitions }, reaction = '') {
  const { word } = items[index];
  const { text, lang } = translationFor(items[index], 'meaning');
  return `<div class="typing-progress">
      <span class="meta">${t('{current} / {total} 語', { current: index + 1, total: items.length })}</span>
      <progress value="${index}" max="${items.length}" aria-label="${t('セットの進捗')}"></progress>
    </div>
    <div class="typing-target">
      <div class="typing-target-copy">
        <h2 class="word" id="typing-target-word" lang="ru">${escape(word)}</h2>
        <p class="meta" lang="${lang}">${escape(text)}</p>
      </div>
      ${mascotView({ reaction })}
    </div>
    <div class="typing-repeat">
      <span class="typing-repeat-count">${t('{current} / {total} 回', { current: repeated, total: repetitions })}</span>
      <progress value="${repeated}" max="${repetitions}" aria-label="${t('この単語を入力できた回数')}"></progress>
    </div>`;
}

function typingKeyboardView() {
  return `<div class="typing-keyboard" role="img" aria-label="${t('ロシア語キーボードの配列')}">
    ${russianKeyboardRows.map((row) => `<div class="typing-keyboard-row" aria-hidden="true">
      ${row.split(' ').map((key) => `<kbd>${key}</kbd>`).join('')}
    </div>`).join('')}
  </div>`;
}

function typingView() {
  if (!typingSession) {
    const sectionIndex = typingSection ?? selectedSection;
    return `${heading('タイピング練習', '1セット5語。正しく打てた回だけ数えます。')}
      <div class="card typing-card">
        <form id="typing-settings" class="typing-settings">
          <label class="typing-field" for="typing-section">${t('練習範囲')}
            <select id="typing-section" name="section">
              ${sections.map((_, index) => `<option value="${index}"${index === sectionIndex ? ' selected' : ''}>${rangeLabel(index)}</option>`).join('')}
            </select>
          </label>
          <label class="typing-field" for="typing-repetitions">${t('1語あたり')}
            <select id="typing-repetitions" name="repetitions">
              ${typingRepeatChoices.map((count) => `<option value="${count}"${count === typingRepetitions ? ' selected' : ''}>${t('{count} 回', { count })}</option>`).join('')}
            </select>
          </label>
          <div class="actions"><button type="submit" class="button primary">${t('練習を始める')}</button></div>
        </form>
      </div>`;
  }

  const { section, items, index, repetitions } = typingSession;
  if (index === items.length) {
    const remaining = sections[section].length - typingOffsets[section];
    return `${heading('タイピング練習', rangeLabel(section))}
      <div class="hero hero-with-mascot typing-result">
        <div class="hero-details">
          <h2>${t('セット完了')}</h2>
          <p>${t('{count}語を{repetitions}回ずつ入力しました。', { count: items.length, repetitions })}</p>
        </div>
        ${mascotView({ completion: true })}
        <div class="actions hero-actions">
          ${button(remaining ? t('次の{count}語', { count: Math.min(remaining, typingSetSize) }) : 'この範囲を最初から練習', 'typing-next', 'primary')}
          ${button('範囲を選ぶ', 'typing-reset')}
        </div>
      </div>`;
  }

  const disabled = typingPromptPending ? ' disabled' : '';
  return `${heading('タイピング練習', rangeLabel(section))}
    <article class="card typing-card">
      <div id="typing-current">${typingPrompt(typingSession)}</div>
      <p id="audio-status" class="typing-audio-status meta" role="status">${typingPromptPending ? t('発音を再生中…') : ''}</p>
      <form id="typing-form" class="typing-form">
        <label for="typing-input">${t('ロシア語を入力')}</label>
        <div class="typing-input-row">
          <input id="typing-input" name="answer" type="text" lang="ru" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="typing-target-word typing-feedback"${disabled}>
          <button type="submit" class="button primary"${disabled}>${t('確認する')}</button>
        </div>
        <p id="typing-feedback" class="typing-feedback meta" role="status" aria-atomic="true"><bdi class="typing-spelling" lang="ru"></bdi> <span class="typing-feedback-message"></span></p>
      </form>
      ${typingKeyboardView()}
      <div class="actions">${button('範囲を選ぶ', 'typing-reset', 'quiet')}</div>
    </article>`;
}

const views = { home: homeView, listen: listenView, quiz: quizView, typing: typingView, review: reviewView };

function closeVideo() {
  widget?.close();
  widget = undefined;
}

function render(focus = false) {
  closeVideo();
  for (const item of navigation) {
    if (item.dataset.screen === screen) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  app.innerHTML = views[screen]();
  if (focus) app.querySelector('h1').focus();
}

function stopAudio() {
  audioRun += 1;
  clearTimeout(audioTimer);
  recording?.pause();
  recording = undefined;
  playing = false;
  window.speechSynthesis?.cancel();
}

function focusBookWord() {
  const headword = app.querySelector('.book-headword[aria-current="true"]');
  headword.focus({ preventScroll: true });
  headword.scrollIntoView({ block: 'nearest' });
}

function go(target, { keepWord = false } = {}) {
  if (!validScreens.includes(target) || !words.length) return;
  stopAudio();
  typingPromptPending = false;
  screen = target;
  const book = target === 'listen' && listenLayout === 'book';
  if (target === 'listen') openWord(book && !keepWord ? bookPageStart(currentIndex) : currentIndex);
  render(!book);
  window.scrollTo(0, 0);
  if (book) focusBookWord();
  if (target === 'typing') playTypingPrompt();
}

function audioStatus(message) {
  const item = document.querySelector('#audio-status');
  if (item) item.textContent = message;
  else announcement.textContent = message;
}

function turnPage(offset) {
  const start = bookPageStart(currentIndex);
  const nextIndex = listenLayout === 'book'
    ? start + (offset < 0 ? -1 : Math.min(bookPageSize, sectionSize - start % sectionSize))
    : currentIndex + offset;
  if (nextIndex < 0 || nextIndex >= words.length) return;
  const continuous = playing;
  currentIndex = nextIndex;
  go('listen');
  if (continuous || readOnTurn) playAudio({ continuous });
}

function showBookWord(index, focus) {
  const previous = currentIndex;
  openWord(index);
  if (bookPageStart(previous) !== bookPageStart(index)) {
    render();
  } else if (previous !== index) {
    const oldHeadword = app.querySelector('.book-headword[aria-current="true"]');
    const newHeadword = app.querySelector(`.book-headword[data-word-index="${index}"]`);
    oldHeadword.removeAttribute('aria-current');
    oldHeadword.tabIndex = -1;
    oldHeadword.closest('.book-entry').classList.remove('is-current');
    newHeadword.setAttribute('aria-current', 'true');
    newHeadword.tabIndex = 0;
    newHeadword.closest('.book-entry').classList.add('is-current');
  }
  if (focus) focusBookWord();
}

function turnBookWord(offset) {
  const nextIndex = currentIndex + offset;
  if (nextIndex < 0 || nextIndex >= words.length) return;
  showBookWord(nextIndex, true);
  playAudio({ continuous: playing });
}

function updateSequenceControl() {
  const control = app.querySelector('[data-action="sequence"]');
  if (control) control.textContent = t(playing ? '停止' : sequenceLabel);
}

function toggleSequence() {
  if (playing) {
    stopAudio();
    updateSequenceControl();
  } else {
    playAudio({ continuous: true });
  }
}

function playAudio({ example, continuous = false, prompt } = {}) {
  stopAudio();
  widget?.pause();
  const run = audioRun;
  const endIndex = Math.min((selectedSection + 1) * sectionSize, words.length) - 1;
  playing = continuous;
  updateSequenceControl();
  audioStatus('');

  function fail(message) {
    if (run !== audioRun) return;
    stopAudio();
    updateSequenceControl();
    audioStatus(message);
    prompt?.onEnd();
  }

  function speakText(content, language, done) {
    const synthesis = window.speechSynthesis;
    const prefix = language.split('-')[0];
    const preferred = language === 'en' ? 'en-US' : language === 'ja' ? 'ja-JP' : language;
    const voices = synthesis?.getVoices().filter(({ lang }) => lang.toLowerCase().split(/[-_]/)[0] === prefix) ?? [];
    const voice = voices.find(({ lang, localService }) => lang === preferred && localService)
      ?? voices.find(({ localService }) => localService)
      ?? voices[0];
    if (!voice) {
      const name = new Intl.DisplayNames([locale], { type: 'language' }).of(prefix);
      fail(t('{language}の読み上げ音声が利用できません。端末の音声設定を確認してください。', { language: name }));
      return;
    }

    const utterance = new SpeechSynthesisUtterance(content);
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.rate = audioRate;
    utterance.onend = () => {
      if (run === audioRun) done?.();
    };
    utterance.onerror = () => fail(t('音声を再生できませんでした。'));
    synthesis.speak(utterance);
  }

  function playWord(word, done) {
    const lower = word.toLowerCase();
    const source = prepositionRecordings.get(lower);
    if (!source) {
      speakText(word, 'ru-RU', done);
      return;
    }

    const clip = new Audio(source);
    recording = clip;
    clip.playbackRate = audioRate;
    const onError = () => {
      if (run !== audioRun || recording !== clip) return;
      recording = undefined;
      clip.pause();
      speakText(lower, 'ru-RU', done);
    };
    clip.addEventListener('error', onError, { once: true });
    clip.addEventListener('ended', () => {
      if (run !== audioRun || recording !== clip) return;
      recording = undefined;
      done?.();
    }, { once: true });
    clip.play().catch(onError);
  }

  function after(delay, next) {
    audioTimer = setTimeout(() => { if (run === audioRun) next(); }, delay);
  }

  function playCard() {
    const entry = words[currentIndex];
    const { text, lang } = translationFor(entry, 'meaning');
    playWord(entry.word, continuous ? () => after(250, () => speakText(text, lang, advance)) : undefined);
  }

  function advance() {
    if (currentIndex === endIndex) {
      playing = false;
      updateSequenceControl();
      return;
    }
    after(700, () => {
      if (listenLayout === 'book') {
        showBookWord(currentIndex + 1, document.activeElement.matches('.book-headword'));
      } else {
        openWord(currentIndex + 1);
        render();
      }
      playCard();
    });
  }

  if (prompt) {
    audioStatus(t('発音を再生中…'));
    const failPrompt = () => fail(t('音声を再生できませんでした。'));
    after(10000, failPrompt);
    try {
      playWord(prompt.word, () => {
        clearTimeout(audioTimer);
        audioStatus('');
        prompt.onEnd();
      });
    } catch {
      failPrompt();
    }
  } else if (example === undefined) {
    playCard();
  } else {
    speakText(example, 'ru-RU');
  }
}

function loadWidget() {
  if (window.YG?.Widget) return Promise.resolve();
  if (!widgetScript) {
    widgetScript = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://youglish.com/public/emb/widget.js';
      script.async = true;
      const fail = () => {
        clearTimeout(timeout);
        script.remove();
        reject(new Error('YouGlish could not be loaded'));
      };
      const timeout = setTimeout(fail, 10000);
      window.onYouglishAPIReady = () => {
        clearTimeout(timeout);
        resolve();
      };
      script.addEventListener('error', fail, { once: true });
      document.head.append(script);
    }).catch((error) => {
      widgetScript = undefined;
      throw error;
    });
  }
  return widgetScript;
}

async function toggleVideo(buttonElement) {
  const panel = document.querySelector('#youglish-panel');
  if (!panel.hidden) {
    closeVideo();
    panel.hidden = true;
    panel.replaceChildren();
    buttonElement.setAttribute('aria-expanded', 'false');
    return;
  }

  const { word } = words[currentIndex];
  const link = `https://youglish.com/pronounce/${encodeURIComponent(word)}/russian`;
  const id = `youglish-player-${++widgetId}`;
  stopAudio();
  updateSequenceControl();
  panel.hidden = false;
  buttonElement.setAttribute('aria-expanded', 'true');
  panel.innerHTML = `<p class="meta" role="status">${t('動画を検索中…')}</p>
    <div id="${id}"></div><a href="${escape(link)}" target="_blank" rel="noopener noreferrer">${t('YouGlishで開く')}</a>`;
  const status = panel.querySelector('[role="status"]');

  try {
    await loadWidget();
    if (!status.isConnected || panel.hidden) return;
    widget = new window.YG.Widget(id, {
      autoStart: 0,
      components: 8 + 16 + 64,
      events: {
        onFetchDone: ({ totalResult }) => {
          status.textContent = totalResult ? '' : t('この単語の動画が見つかりませんでした。');
        },
        onError: () => { status.textContent = t('動画を再生できませんでした。'); },
      },
    });
    widget.fetch(word, 'russian');
  } catch {
    status.textContent = t('YouGlishを読み込めませんでした。');
  }
}

function answerQuestion(optionIndex) {
  if (quiz.answers[quiz.index]) return;
  const { word, options } = quiz.questions[quiz.index];
  if (!options[optionIndex]) return;
  const correct = options[optionIndex].text === translationFor(word, 'meaning').text;
  quiz.answers.push({ id: word.id, optionIndex, correct });
  setStatus(word.id, correct ? 'correct' : 'missed');
  announcement.textContent = t(correct ? '正解。' : '不正解。');
  render();
  app.querySelector('[data-action="next-question"]').focus();
}

function startTyping(section, repetitions) {
  const source = sections[section];
  if (!source || !typingRepeatChoices.includes(repetitions)) return;
  typingSection = section;
  typingRepetitions = repetitions;
  const offset = typingOffsets[section] ?? 0;
  const start = offset < source.length ? offset : 0;
  typingSession = { section, repetitions, start, items: source.slice(start, start + typingSetSize), index: 0, repeated: 0 };
  saveProgress();
  go('typing');
}

function playTypingPrompt() {
  const word = typingSession?.items[typingSession.index]?.word;
  if (!word) return;

  function setPending(pending) {
    typingPromptPending = pending;
    const form = app.querySelector('#typing-form');
    const input = form.elements.namedItem('answer');
    input.disabled = pending;
    form.querySelector('button[type="submit"]').disabled = pending;
    const focused = document.activeElement;
    if (!pending && (focused === document.body || app.contains(focused))) input.focus({ preventScroll: true });
  }

  setPending(true);
  playAudio({ prompt: { word, onEnd: () => setPending(false) } });
}

function normalizeTyping(text) {
  return text.normalize('NFC').replaceAll('\u0301', '').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('ru');
}

function submitTyping(form) {
  const session = typingSession;
  const word = session?.items[session.index];
  if (!word || typingPromptPending) return;
  const input = form.elements.namedItem('answer');
  const feedback = form.querySelector('#typing-feedback');
  const spelling = feedback.querySelector('.typing-spelling');
  const message = feedback.querySelector('.typing-feedback-message');
  spelling.textContent = input.value.trim();
  const typed = normalizeTyping(spelling.textContent);
  if (typed !== normalizeTyping(word.word)) {
    input.setAttribute('aria-invalid', 'true');
    feedback.dataset.result = 'invalid';
    message.textContent = t(typed ? 'つづりを見直して、もう一度入力してください。' : '表示された単語を入力してください。');
    if (typed) app.querySelector('.typing-mascot').outerHTML = mascotView({ reaction: 'invalid' });
    input.focus({ preventScroll: true });
    return;
  }

  session.repeated += 1;
  if (session.repeated === session.repetitions) {
    progress[word.id] ??= 'seen';
    session.index += 1;
    session.repeated = 0;
    typingOffsets[session.section] = session.start + session.index;
  }
  saveProgress();
  if (session.index === session.items.length) {
    go('typing');
    celebrateCompletion();
    return;
  }

  app.querySelector('#typing-current').innerHTML = typingPrompt(session, 'valid');
  input.value = '';
  input.removeAttribute('aria-invalid');
  feedback.dataset.result = 'valid';
  message.textContent = session.repeated
    ? t('正しく入力できました。あと {count} 回。', { count: session.repetitions - session.repeated })
    : t('次の単語に進みました。');
  if (session.repeated) input.focus({ preventScroll: true });
  else playTypingPrompt();
}

const actions = {
  resume: () => go('listen', { keepWord: true }),
  'open-section': ({ dataset }) => {
    currentIndex = Number(dataset.index) * sectionSize;
    go('listen');
  },
  previous: () => turnPage(-1),
  next: () => turnPage(1),
  'listen-layout': ({ dataset }) => {
    if (listenLayout === dataset.layout) return;
    listenLayout = dataset.layout;
    go('listen');
  },
  'book-word': ({ dataset }) => {
    showBookWord(Number(dataset.wordIndex), true);
    playAudio();
  },
  speak: () => playAudio(),
  'speak-example': ({ dataset }) => {
    playAudio({ example: words[Number(dataset.wordIndex)].examples[Number(dataset.index)].ru });
  },
  sequence: toggleSequence,
  video: toggleVideo,
  'quiz-screen': () => { quiz = null; go('quiz'); },
  'start-quiz': () => {
    selectedSection = Number(document.querySelector('#quiz-section').value);
    startQuiz(sections[selectedSection]);
  },
  'daily-quiz': () => startQuiz(words, '今日の5問', 5),
  'reset-quiz': () => { quiz = null; go('quiz'); },
  answer: ({ dataset }) => answerQuestion(Number(dataset.index)),
  'next-question': () => {
    quiz.index += 1;
    render(true);
    if (quiz.index === quiz.questions.length) celebrateCompletion();
  },
  'retry-quiz': () => startQuiz(quiz.answers.filter(({ correct }) => !correct).map(({ id }) => byId.get(id)), '今回の間違い'),
  'typing-next': () => startTyping(typingSession.section, typingSession.repetitions),
  'typing-reset': () => {
    typingSession = null;
    saveProgress();
    go('typing');
  },
  'review-quiz': () => startQuiz(missedWords(), '間違えた単語'),
  'review-word': ({ dataset }) => {
    currentIndex = words.findIndex(({ id }) => id === Number(dataset.id));
    go('listen', { keepWord: true });
  },
};

for (const item of navigation) item.addEventListener('click', () => go(item.dataset.screen));
languageSelect.addEventListener('change', () => changeLocale(languageSelect.value));
document.querySelector('#brand-home').addEventListener('click', (event) => {
  if (!words.length || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  go('home');
});
app.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-action]');
  if (trigger) actions[trigger.dataset.action]?.(trigger);
});
app.addEventListener('submit', (event) => {
  const form = event.target;
  if (form.id === 'typing-settings') {
    event.preventDefault();
    startTyping(Number(form.elements.namedItem('section').value), Number(form.elements.namedItem('repetitions').value));
  } else if (form.id === 'typing-form') {
    event.preventDefault();
    submitTyping(form);
  }
});
app.addEventListener('input', (event) => {
  if (event.target.id !== 'typing-input' || !event.target.hasAttribute('aria-invalid')) return;
  event.target.removeAttribute('aria-invalid');
  const feedback = event.target.form.querySelector('#typing-feedback');
  delete feedback.dataset.result;
  feedback.querySelector('.typing-spelling').textContent = '';
  feedback.querySelector('.typing-feedback-message').textContent = '';
});
app.addEventListener('change', (event) => {
  if (event.target.id === 'audio-rate') audioRate = Number(event.target.value);
  if (event.target.id === 'read-on-turn') {
    readOnTurn = event.target.checked;
    saveProgress();
  }
});
document.addEventListener('keydown', (event) => {
  if (screen !== 'listen' || event.defaultPrevented || event.isComposing
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target;
  if (target.closest?.('input, select, textarea, [contenteditable]')) return;

  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    if (!event.repeat) turnPage(event.key === 'ArrowLeft' ? -1 : 1);
  } else if (listenLayout === 'book' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    event.preventDefault();
    if (!event.repeat) turnBookWord(event.key === 'ArrowUp' ? -1 : 1);
  } else if ((event.code === 'Space' || event.key === ' ')
    && (target.matches?.('.book-headword') || !target.closest?.('button, a[href]'))) {
    event.preventDefault();
    if (!event.repeat) toggleSequence();
  }
});

async function addShortExamples() {
  try {
    const response = await fetch('./short-examples.json');
    if (!response.ok) return;
    const additions = await response.json();
    if (!Array.isArray(additions)) return;
    for (const { id, word, ru, translation, en, stressed, ipa, source } of additions) {
      const entry = byId.get(id);
      if (entry?.word !== word || !Array.isArray(entry?.examples)
        || typeof ru !== 'string' || (typeof translation !== 'string' && typeof en !== 'string')) continue;
      entry.examples.push({ ru, translation, en, stressed, ipa, source, short: true });
    }
  } catch {
    // The original examples remain available if the supplementary file is missing.
  }
}

function showDataError() {
  app.innerHTML = `${heading('教材を読み込めませんでした')}
    <div class="card empty-state"><p>${t('アプリのフォルダでローカルサーバーを起動し、ブラウザから開いてください。')}</p></div>`;
}

async function initialize() {
  try {
    if (localStorage.getItem(localeKey) === 'en') locale = 'en';
  } catch {
    // Use the default locale when storage is unavailable.
  }
  updateLanguageUi();
  window.speechSynthesis?.getVoices();
  try {
    let response = await fetch('./words.json');
    if (response.status === 404) {
      response = await fetch('./demo-words.json');
      demo = true;
    }
    if (!response.ok) throw new Error('Word data could not be loaded');
    const data = await response.json();
    words = Array.isArray(data) ? data : data?.words;
    translationLanguage = languageTag(data?.translationLanguage) ?? 'en';
    if (!Array.isArray(words) || !words.length) throw new Error('Word data is empty');
    byId = new Map(words.map((word) => [word.id, word]));
    if (!demo) await addShortExamples();
    for (let start = 0; start < words.length; start += sectionSize) {
      sections.push(words.slice(start, start + sectionSize));
    }
    storageKey = demo ? 'rs-words:demo:v1' : 'rs-words:study:v1';
    loadProgress();
    render();
    ready = true;
  } catch {
    showDataError();
  } finally {
    app.setAttribute('aria-busy', 'false');
  }
}

initialize();

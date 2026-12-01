const IDENTIFIER = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
const REGEX_PREFIX = new Set([
  'await', 'case', 'default', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of',
  'return', 'throw', 'typeof', 'void', 'yield',
]);
const CONTROL = new Set(['catch', 'for', 'if', 'switch', 'while', 'with']);
const DELIMITERS = { '(': ')', '[': ']', '{': '}' };
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const GENERIC = /\s*(?:[,=]|extends\s+(?!\s*[=/>])|>\s*\([^<>]*\)\s*=>)/y;

function codeState(interpolation = -1) {
  return { kind: 'code', interpolation, delimiters: [], expressionExpected: true, last: '' };
}

function remember(state, token, expressionExpected = false) {
  state.last = token;
  state.expressionExpected = expressionExpected;
}

function jsxStart(text, index) {
  if (text[index + 1] === '>') return true;
  IDENTIFIER.lastIndex = index + 1;
  if (!IDENTIFIER.exec(text)) return false;
  // Separators and constraints distinguish generic arrows. A single parameter
  // is also valid in a function type, where the parenthesized signature follows.
  GENERIC.lastIndex = IDENTIFIER.lastIndex;
  return !GENERIC.test(text);
}

/**
 * Scans source once. Both views keep source offsets. The code view retains literal values;
 * the bare view retains only their delimiters and the executable expressions in templates/JSX.
 * Delimiter ends point just after the closing character, in either view.
 */
export function lexSource(text, jsxEnabled) {
  const code = text.split('');
  const bare = code.slice();
  const ends = new Map();
  const states = [codeState()];
  const hide = (start, end, comment = false) => {
    for (let index = start; index < end; index++) {
      if (LINE_BREAK.test(text[index])) continue;
      bare[index] = ' ';
      if (comment) code[index] = ' ';
    }
  };

  let index = 0;
  while (states.length > 0) {
    const state = states.at(-1);
    const char = text[index];
    const inRegex = state.kind === 'regex' || state.kind === 'regex_class';
    if (char === undefined && !inRegex) break;
    const next = text[index + 1];
    let length = 1;

    switch (state.kind) {
      case 'line_comment':
        if (LINE_BREAK.test(char)) states.pop();
        else hide(index, index + 1, true);
        break;

      case 'block_comment':
        if (char === '*' && next === '/') {
          length = 2;
          states.pop();
        }
        hide(index, index + length, true);
        break;

      case 'single_quote':
      case 'double_quote': {
        const quote = state.kind === 'single_quote' ? "'" : '"';
        if (char === quote || (!state.jsx && LINE_BREAK.test(char))) states.pop();
        else if (char === '\\' && !state.jsx && next !== undefined) length = next === '\r' && text[index + 2] === '\n' ? 3 : 2;
        if (char !== quote || state.jsx) hide(index, index + length);
        break;
      }

      case 'template':
        if (char === '`') states.pop();
        else if (char === '$' && next === '{') {
          states.push(codeState(index + 1));
          length = 2;
        } else {
          if (char === '\\' && next !== undefined) length = 2;
          hide(index, index + length);
        }
        break;

      case 'regex':
      case 'regex_class':
        if (char === undefined || LINE_BREAK.test(char)) {
          // A candidate with no closing slash is division. Scan its operand as code.
          states.pop();
          remember(states.at(-1), '/', true);
          index = state.start + 1;
          continue;
        }
        if (char === '\\' && next !== undefined && !LINE_BREAK.test(next)) length = 2;
        else if (char === '[') state.kind = 'regex_class';
        else if (char === ']') state.kind = 'regex';
        else if (char === '/' && state.kind === 'regex') {
          hide(state.start + 1, index);
          states.pop();
          IDENTIFIER.lastIndex = index + 1;
          const flags = IDENTIFIER.exec(text);
          if (flags) length += flags[0].length;
        }
        break;

      case 'jsx':
        if (char === '{' && state.typeDepth === 0) states.push(codeState(index));
        else if (state.part === 'text' && char === '<') {
          state.part = 'tag';
          state.closing = next === '/';
          if (state.closing) {
            hide(index + 1, index + 2);
            length = 2;
          }
        } else if (state.part === 'tag' && (char === '"' || char === "'")) {
          states.push({ kind: char === "'" ? 'single_quote' : 'double_quote', jsx: true });
          hide(index, index + 1);
        } else if (state.part === 'tag' && char === '<') {
          state.typeDepth++;
          hide(index, index + 1);
        } else if (state.part === 'tag' && char === '>' && text[index - 1] !== '=') {
          if (state.typeDepth > 0) {
            state.typeDepth--;
            hide(index, index + 1);
          } else {
            if (state.closing) state.elements--;
            else if (text[index - 1] !== '/') state.elements++;
            if (state.elements === 0) states.pop();
            else state.part = 'text';
          }
        } else hide(index, index + 1);
        break;

      case 'code': {
        if (/\s/.test(char)) break;
        if ((char === '/' && (next === '/' || next === '*')) || (index === 0 && char === '#' && next === '!')) {
          states.push({ kind: next === '*' ? 'block_comment' : 'line_comment' });
          length = 2;
          hide(index, index + length, true);
        } else if (char === "'" || char === '"' || char === '`') {
          const kind = char === "'" ? 'single_quote' : char === '"' ? 'double_quote' : 'template';
          states.push({ kind });
          remember(state, 'literal');
        } else if (char === '/' && state.expressionExpected) {
          states.push({ kind: 'regex', start: index });
          remember(state, 'literal');
        } else if (jsxEnabled && char === '<' && state.expressionExpected && jsxStart(text, index)) {
          states.push({ kind: 'jsx', part: 'tag', closing: false, elements: 0, typeDepth: 0 });
          remember(state, 'literal');
        } else if (Object.hasOwn(DELIMITERS, char)) {
          const control = char === '(' && CONTROL.has(state.last);
          const block = char === '{' && ['', ';', 'block', 'control', 'do', 'else', 'finally', 'try'].includes(state.last) &&
            (state.last !== '' || state.interpolation === -1);
          state.delimiters.push({ index, close: DELIMITERS[char], control, block });
          remember(state, char, true);
        } else if (char === ')' || char === ']' || char === '}') {
          const open = state.delimiters.at(-1);
          if (open?.close === char) {
            state.delimiters.pop();
            ends.set(open.index, index + 1);
            const token = open.control ? 'control' : open.block ? 'block' : char;
            remember(state, token, open.control || open.block);
          } else if (!open && char === '}' && state.interpolation !== -1) {
            ends.set(state.interpolation, index + 1);
            states.pop();
          } else remember(state, char);
        } else {
          IDENTIFIER.lastIndex = index;
          const word = IDENTIFIER.exec(text)?.[0];
          if (word) {
            const property = state.last === '.';
            remember(state, property ? 'property' : word, !property && REGEX_PREFIX.has(word));
            length = word.length;
          } else if (char === '.' && text.startsWith('...', index)) {
            remember(state, '...', true);
            length = 3;
          } else if ((char === '+' || char === '-') && next === char) {
            remember(state, char + next, state.expressionExpected);
            length = 2;
          } else {
            // TypeScript's postfix non-null assertion leaves an expression before the slash.
            remember(state, char, char === '!' ? state.expressionExpected : ',=:[&|?;+-*/%<>~^'.includes(char));
          }
        }
        break;
      }
    }

    index += length;
  }

  return { code: code.join(''), bare: bare.join(''), ends };
}

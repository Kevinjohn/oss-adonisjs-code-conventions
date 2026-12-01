const IDENTIFIER = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/uy;
const REGEX_PREFIX = new Set([
  'await', 'case', 'default', 'delete', 'do', 'else', 'in', 'instanceof', 'new', 'of',
  'return', 'throw', 'typeof', 'void', 'yield',
]);
const CONTROL = new Set(['catch', 'for', 'for await', 'if', 'switch', 'while', 'with']);
const STATEMENT_START = new Set(['block_open', 'block', 'control', ';', 'export', 'default', 'declare', 'async_declaration']);
const BLOCK_PREFIX = new Set(['block_open', 'block', 'control', ';', 'do', 'else', 'finally', 'try']);
const DELIMITERS = { '(': ')', '[': ']', '{': '}' };
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const GENERIC = /\s*(?:[,=]|extends\s+(?!\s*[=/>]))/y;
const TRIVIA = /(?:\s+|\/\/[^\n\r\u2028\u2029]*|\/\*[^]*?\*\/)*/y;
const TYPE_PREFIX = new Set(['extends', 'is', 'keyof', 'readonly', 'infer']);
const TYPE_STOP = new Set(['class', 'const', 'export', 'function', 'interface', 'let', 'var']);

function codeState(interpolation = -1) {
  return {
    kind: 'code', interpolation, delimiters: [], expressionExpected: true, last: '', lineBreak: false, angle: null, typedBody: null,
  };
}

function remember(state, token, expressionExpected = false) {
  state.last = token;
  state.expressionExpected = expressionExpected;
}

function statementScope(state) {
  const block = state.delimiters.at(-1);
  return block ? block.body : state.interpolation === -1;
}

function startsStatement(state, lineBreak) {
  return statementScope(state) &&
    (STATEMENT_START.has(state.last) || state.last === '' || (lineBreak && !state.expressionExpected));
}

function functionHeader(token) {
  return token === 'function_declaration' || token === 'function_expression';
}

function rememberWord(state, word, lineBreak) {
  const property = state.last === '.';
  if (word === 'function' && !property) {
    remember(state, startsStatement(state, lineBreak) ? 'function_declaration' : 'function_expression');
  } else if (word === 'async' && startsStatement(state, lineBreak) && !property) remember(state, 'async_declaration');
  else if (word === 'await' && state.last === 'for') remember(state, 'for await');
  else if (word === 'as' && !property && !state.expressionExpected) remember(state, 'as');
  else if (state.last === 'as' || state.last === 'type_qualifier') remember(state, 'asserted_type');
  else if (!functionHeader(state.last)) remember(state, property ? 'property' : word, !property && REGEX_PREFIX.has(word));
}

function jsxState() {
  return { kind: 'jsx', part: 'tag', closing: false, elements: 0, typeDepth: 0, attribute: false };
}

function skipTrivia(text, index) {
  TRIVIA.lastIndex = index;
  TRIVIA.exec(text);
  return TRIVIA.lastIndex;
}

function jsxStart(text, index) {
  if (text[index + 1] === '>') return true;
  IDENTIFIER.lastIndex = index + 1;
  if (!IDENTIFIER.exec(text)) return false;
  const afterName = skipTrivia(text, IDENTIFIER.lastIndex);
  GENERIC.lastIndex = afterName;
  if (GENERIC.test(text)) return false;
  if (text[afterName] !== '>') return true;
  const open = skipTrivia(text, afterName + 1);
  if (text[open] !== '(') return true;

  // A single generic parameter can introduce a function type. Its parameter
  // list can contain nested types, strings and comments, just like other code.
  const end = scanSource(text, false, { index: open, close: ')' });
  return end === -1 || !text.startsWith('=>', skipTrivia(text, end));
}

/**
 * Both views keep source offsets. The code view retains literal values;
 * the bare view retains only their delimiters and the executable expressions in templates/JSX.
 * Delimiter ends point just after the closing character, in either view.
 */
export function lexSource(text, jsxEnabled) {
  return scanSource(text, jsxEnabled);
}

// Ambiguous angle syntax can probe a delimited span without producing source views.
function scanSource(text, jsxEnabled, probe) {
  const code = probe ? null : text.split('');
  const bare = code?.slice();
  const ends = probe ? null : new Map();
  const returnType = probe?.close === '{';
  const typeProbe = returnType || probe?.close === '>';
  const typeDepth = returnType ? 0 : 1;
  const states = [codeState()];
  const hide = (start, end, comment = false) => {
    if (probe) return;
    for (let index = start; index < end; index++) {
      if (LINE_BREAK.test(text[index])) continue;
      bare[index] = ' ';
      if (comment) code[index] = ' ';
    }
  };

  let index = probe?.index ?? 0;
  while (states.length > 0) {
    const state = states.at(-1);
    const char = text[index];
    const inRegex = state.kind === 'regex' || state.kind === 'regex_class';
    if (char === undefined && !inRegex) break;
    const next = text[index + 1];
    let length = 1;

    switch (state.kind) {
      case 'line_comment':
        if (LINE_BREAK.test(char)) {
          states.pop();
          states.at(-1).lineBreak = true;
        } else hide(index, index + 1, true);
        break;

      case 'block_comment':
        if (LINE_BREAK.test(char)) states.at(-2).lineBreak = true;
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

      case 'jsx': {
        const attribute = state.attribute;
        if (state.part === 'tag' && state.typeDepth === 0 && !/\s/.test(char)) state.attribute = char === '=';
        if (char === '<' && attribute) states.push(jsxState());
        else if (char === '{' && state.typeDepth === 0) states.push(codeState(index));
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
      }

      case 'code': {
        if (/\s/.test(char)) {
          if (LINE_BREAK.test(char)) state.lineBreak = true;
          break;
        }
        if ((char === '/' && (next === '/' || next === '*')) || (index === 0 && char === '#' && next === '!')) {
          states.push({ kind: next === '*' ? 'block_comment' : 'line_comment' });
          length = 2;
          hide(index, index + length, true);
          index += length;
          continue;
        }
        const { lineBreak } = state;
        state.lineBreak = false;
        if (typeProbe && (char === '/' || (char === ';' && state.delimiters.length === typeDepth))) return -1;
        if (returnType && char === '{' && state.delimiters.length === 0 &&
          !state.expressionExpected && !TYPE_PREFIX.has(state.last)) return index;
        if (char === "'" || char === '"' || char === '`') {
          const kind = char === "'" ? 'single_quote' : char === '"' ? 'double_quote' : 'template';
          states.push({ kind });
          remember(state, 'literal');
        } else if (char === '/' && state.expressionExpected) {
          states.push({ kind: 'regex', start: index });
          remember(state, 'literal');
        } else if (jsxEnabled && char === '<' && state.expressionExpected && jsxStart(text, index)) {
          states.push(jsxState());
          remember(state, 'literal');
        } else if (char === '=' && next === '>') {
          remember(state, 'arrow', true);
          length = 2;
        } else if (char === '<' && !probe && (state.last === 'asserted_type' || functionHeader(state.last))) {
          const end = scanSource(text, false, { index, close: '>' });
          if (end !== -1) state.angle = { end, token: state.last };
          remember(state, char, true);
        } else if (char === '>' && state.angle?.end === index + 1) {
          remember(state, state.angle.token);
          state.angle = null;
        } else if (char === ':' && !probe &&
          (state.last === 'function_declaration_body' || state.last === 'function_expression_body')) {
          const open = scanSource(text, false, { index: index + 1, close: '{' });
          if (open !== -1) state.typedBody = { open, token: state.last };
          remember(state, char, true);
        } else if (Object.hasOwn(DELIMITERS, char) || (typeProbe && char === '<')) {
          let prior = state.last;
          if (state.typedBody?.open === index) {
            prior = state.typedBody.token;
            state.typedBody = null;
          }
          const control = char === '(' && CONTROL.has(prior);
          const params = char === '(' && functionHeader(prior) ? prior : '';
          const block = char === '{' && !typeProbe && (prior === 'function_declaration_body' ||
            (statementScope(state) && (BLOCK_PREFIX.has(prior) || prior === '')));
          const body = char === '{' && (block || prior === 'arrow' || prior === ')' || prior === 'function_expression_body');
          state.delimiters.push({ index, close: DELIMITERS[char] ?? '>', control, params, block, body });
          remember(state, body ? 'block_open' : char, true);
        } else if (char === ')' || char === ']' || char === '}' || (typeProbe && char === '>')) {
          const open = state.delimiters.at(-1);
          if (open?.close === char) {
            if (!returnType && open.index === probe?.index) return index + 1;
            state.delimiters.pop();
            ends?.set(open.index, index + 1);
            const token = open.params ? open.params + '_body' : open.control ? 'control' : open.block ? 'block' : char;
            remember(state, token, open.control || open.block);
          } else if (!open && char === '}' && state.interpolation !== -1) {
            ends?.set(state.interpolation, index + 1);
            states.pop();
          } else if (probe) return -1;
          else remember(state, char);
        } else {
          IDENTIFIER.lastIndex = index;
          const word = IDENTIFIER.exec(text)?.[0];
          if (word) {
            if (returnType && state.delimiters.length === 0 && TYPE_STOP.has(word)) return -1;
            rememberWord(state, word, lineBreak);
            length = word.length;
          } else if (char === '*' && functionHeader(state.last)) {
            // A generator marker is part of the function header.
          } else if (char === '.' && state.last === 'asserted_type') {
            remember(state, 'type_qualifier');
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

  return probe ? -1 : { code: code.join(''), bare: bare.join(''), ends };
}

// The message box: its markup and plain-text forms and the window that shows a page of text.

export function normalizeDialogueMarkup(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:i|em)\b[^>]*>/gi, '*')
    .replace(/<\/?(?:b|strong)\b[^>]*>/gi, '**');
}

export function plainDialogueText(value) {
  return String(value ?? '')
    .replace(/<br\s*\/?\s*>/gi, '\n')
    .replace(/<\/?(?:i|em|b|strong)\b[^>]*>/gi, '');
}

// Older MWG bundles construct MessageBox text with a plain Label. RPG Maker
// text commonly contains inline <i>/<b> tags, so upgrade the body when the
// bundle exposes RichLabel. Choices stay plain because ListView still uses a
// regular Label. RichLabel owns the reveal so markup markers never leak.
export function createDialogueBox(mwg, options) {
  const pages = (options.pages || []).map(page => typeof page === 'string'
    ? normalizeDialogueMarkup(page)
    : { ...page, text: normalizeDialogueMarkup(page.text) });
  const choices = (options.choices || []).map(choice => ({ ...choice, text: plainDialogueText(choice.text) }));
  const box = new mwg.MessageBox({ ...options, pages, choices });
  if (!mwg.RichLabel || !box.body || !box.content) return box;
  const oldBody = box.body;
  const body = new mwg.RichLabel({
    wrapWidth: box.contentWidth,
    tagStyles: {
      i: { fontStyle: 'italic' },
      em: { fontStyle: 'italic' },
      b: { fontWeight: 'bold' },
      strong: { fontWeight: 'bold' }
    }
  });
  body.x = oldBody.x;
  body.y = oldBody.y;
  box.content.removeChild(oldBody);
  oldBody.destroy();
  box.content.addChild(body);
  box.body = body;
  let renderedPage = box.pageIndex;
  body.showProgressive(box.pageText, options.speed ?? 40);
  box.renderBody = () => {
    if (renderedPage === box.pageIndex) return;
    renderedPage = box.pageIndex;
    body.showProgressive(box.pageText, options.speed ?? 40);
  };
  const update = box.update.bind(box);
  let revealedCharacters = 0;
  let revealedPageIndex = box.pageIndex;
  const updateReveal = body.updateReveal.bind(body);
  body.updateReveal = dt => {
    if (revealedPageIndex !== box.pageIndex) { revealedPageIndex = box.pageIndex; revealedCharacters = 0; }
    const done = updateReveal(dt);
    const now = Number(body.reveal?.revealed) || 0;
    for (let index = revealedCharacters; index < now; index++) options.onCharacter?.(index);
    revealedCharacters = now;
    return done;
  };
  box.update = dt => {
    body.updateReveal(dt);
    update(dt);
  };
  const handleAction = box.handleAction.bind(box);
  box.handleAction = action => {
    if (action === 'confirm' && !box.pageComplete) body.completeReveal();
    return handleAction(action);
  };
  return box;
}

// These builders return ordinary external-project Flow Atlas configurations.
const click = selector => ({ click: selector });
const fill = (selector, value) => ({ fill: selector, value });
const valueOf = selector => ({ selector, property: 'value' });
const step = (title, actions, expect) => ({ title, actions, expect });

export function gitea(s, number, fault = false) {
  const issues = '/' + s.repo + '/issues';
  const issue = issues + '/' + number;
  const draft = 'textarea[placeholder="Leave a comment"]';
  const titleField = '#issue-title-editor input[name=title]';
  const preview = click('a[data-tab-for=markdown-previewer]');
  const write = click('a[data-tab-for=markdown-writer]');
  const approve = 'Release summary approved.';
  const revision = 'Link the migration guide.';
  const publish = 'Ready for publication.';
  const renamed = 'Published release notes';
  const prefix = ['sign-in', 'draft', 'preview'];
  return { name: 'Gitea evaluation', baseURL: s.url, flows: [{
    id: 'issue-review', title: 'Review a private release issue',
    path: '/user/login?redirect_to=' + encodeURIComponent(issue), ready: '#user_name',
    observe: {
      State: '.issue-state-label', Title: valueOf(titleField), Draft: valueOf(draft),
      Editor: 'a.active[data-tab-for]',
      Preview: 'form:has(a.active[data-tab-for=markdown-previewer]) .render-preview, a.active[data-tab-for=markdown-writer]'
    },
    steps: {
      'sign-in': step('Sign in to the private issue', [
        fill('#user_name', s.user), fill('#password', s.password), click('button:has-text("Sign In")')
      ], { State: 'Open', Title: 'Review release notes', Editor: 'Write' }),
      draft: step('Draft the approval', [fill(draft, approve)], { Draft: approve }),
      preview: step('Preview the rendered comment', [preview], { Editor: 'Preview', Preview: approve }),
      accept: step('Keep the approval', [write], { Draft: approve, Editor: 'Write' }),
      revise: step('Request a documentation change', [write, fill(draft, revision)], { Draft: revision }),
      'preview-revision': step('Check the revised comment', [preview], { Preview: revision }),
      'return-to-draft': step('Return to the revision', [write], { Draft: revision, Editor: 'Write' }),
      post: step('Post the comment', [click('#comment-button')], { State: 'Open', Draft: '' }),
      revisit: step('Reopen the issue from its list', [
        click('a[href="' + issues + '"]'), click('a.list-item-large-title[href="' + issue + '"]')
      ], { State: 'Open', Title: 'Review release notes', Editor: 'Write' }),
      rename: step('Prepare the publication title', [write, click('#issue-title-edit-show'), fill(titleField, renamed)],
        { Title: renamed, Editor: 'Write' }),
      'release-note': step('Save the title and draft the closing note', [
        click('#issue-title-editor button[type=submit]'),
        fill('.page-content:has(#issue-title-display h1:has-text("Published release notes")) ' + draft, publish)
      ], { Title: renamed, Draft: publish }),
      close: step('Close with the publication note', [click(fault ? '#comment-button' : '#status-button')],
        { State: 'Closed', Title: renamed, Draft: '' }),
      reopen: step('Reopen for a final check', [click('#status-button')], { State: 'Open', Title: renamed }),
      finish: step('Close the reviewed issue', [click('#status-button')], { State: 'Closed', Title: renamed })
    },
    paths: [
      { id: 'main', title: 'Approve and comment', steps: [...prefix, 'accept', 'post', 'revisit'] },
      { id: 'revise', title: 'Request a revision', steps: [...prefix, 'revise', 'preview-revision', 'return-to-draft', 'post', 'revisit'] },
      { id: 'publish', title: 'Close for publication', steps: [...prefix, 'rename', 'release-note', 'close', 'reopen', 'finish'] }
    ]
  }] };
}

export function pocketbase(s, { fault = false, reordered = false, wholeList = false } = {}) {
  const candidate = 'Release candidate', guide = 'Migration guide';
  const formTitle = 'textarea[name=title]';
  const active = 'button.nav-item.active';
  const select = stage => [click('button.selected-container'), click('button.select-option:text-is("' + stage + '")')];
  const create = click('button:has(> span.txt:text-is("Create"))');
  const refresh = click('button[aria-label=Refresh]');
  const no = click('[data-modal-state=open] button:has(> span.txt:text-is("No"))');
  const warning = 'You have unsaved changes. Do you really want to discard them?';
  const prompt = '[data-modal-state=open] h6.block.txt-center';
  const filter = '[data-placeholder="Search term or filter..."]';
  const scratchFilter = 'title = "Discarded candidate"';
  const emptyResult = 'body:has(' + filter + ':not(:empty)) tbody td[colspan] .txt-bold';
  const discardActions = fault ? [no, create] : [click('button:has-text("Yes, discard")')];
  const discard = wholeList ? step('Discard the unsaved record', discardActions,
    { Editor: 'releases', Count: 'Total: 3', 'First title': guide }) :
    step('Discard and find the draft', [...discardActions, fill(filter, scratchFilter), { press: filter, value: 'Enter' }],
      { Filter: scratchFilter, Count: 'Total: 0', 'First title': 'No records found.' });
  const prefix = ['sign-in', 'new', 'prepare'];
  const keepPath = { id: 'keep', title: 'Keep editing and save', steps: [...prefix, 'rename', 'cancel', 'keep', 'save-guide', 'refresh'] };
  const discardPath = { id: 'discard', title: 'Discard a draft', steps: [...prefix, 'scratch', 'cancel', 'discard', 'refresh'] };
  return { name: 'PocketBase evaluation', baseURL: s.url, flows: [{
    id: 'release-record', title: 'Publish or discard a release record', path: '/_/', ready: '#login_identity',
    observe: {
      Collection: active, Count: '.total-count', Filter: filter,
      Editor: 'button.selected-container, body:not(:has(button.selected-container)) ' + active,
      Draft: valueOf(formTitle + ', body:not(:has(' + formTitle + ')) input[placeholder="Search collections..."]'),
      Prompt: prompt + ', body:not(:has(' + prompt + ')) ' + active,
      'First title': 'tbody td[data-name=title], ' + emptyResult,
      'First stage': 'tbody td[data-name=stage], ' + emptyResult
    },
    steps: {
      'sign-in': step('Sign in and open releases', [
        fill('#login_identity', s.user), fill('#login_pass', s.password),
        click('button:has-text("Login")'), click('button[title=releases]')
      ], { Collection: 'releases', Editor: 'releases' }),
      new: step('Start a release record', [click('button.new-record-btn')], { Editor: '- Select -', Draft: '' }),
      prepare: step('Draft the release candidate', [fill(formTitle, candidate), ...select('review')],
        { Draft: candidate, Editor: 'review' }),
      create: step('Create the review record', [create], { Editor: 'releases', 'First title': candidate, 'First stage': 'review' }),
      edit: step('Reopen the saved candidate', [click('tbody tr:has-text("Release candidate")')], { Draft: candidate, Editor: 'review' }),
      approve: step('Approve the candidate', select('approved'), { Editor: 'approved' }),
      save: step('Save the approval', [click('button:has-text("Save changes")')], { Editor: 'releases', 'First stage': 'approved' }),
      refresh: step('Read back the saved list', [refresh], { Collection: 'releases', Editor: 'releases' }),
      rename: step('Draft the migration guide', [fill(formTitle, guide)], { Draft: guide, Editor: 'review' }),
      cancel: step('Review the discard prompt', [click('button:has-text("Close")')], { Prompt: warning }),
      keep: step('Keep editing the guide', [no], { Prompt: 'releases', Draft: guide, Editor: 'review' }),
      'save-guide': step('Create the guide', [create], { Editor: 'releases', 'First title': guide, 'First stage': 'review' }),
      scratch: step('Draft a scratch record', [fill(formTitle, 'Discarded candidate')], { Draft: 'Discarded candidate' }),
      discard
    },
    paths: [
      { id: 'main', title: 'Approve a release', steps: [...prefix, 'create', 'edit', 'approve', 'save', 'refresh'] },
      ...(reordered ? [discardPath, keepPath] : [keepPath, discardPath])
    ]
  }] };
}

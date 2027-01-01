import type { Attachment, HarnessModelsView, Message, Session, SessionSnapshot } from '@yoke/contracts';
import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { axeViolations } from '@yoke/ui/testing';
import { describe, expect, it } from 'vitest';
import { listed, machine, ME, PROJECT_ID, projects, sessions } from '../../demo/demo-data.ts';
import { harnessModels } from '../../demo/demo-models.ts';
import { SESSION_DEFAULTS } from '../../demo/demo-settings.ts';
import { apiError, deferred, FakeServer, page, type RecordedCall } from '../../testing/fake-server.ts';
import { renderApp } from '../../testing/render-app.tsx';
import { answerSettings, MODELS } from '../../testing/settings-answers.ts';
import { snapshotOf } from '../../testing/snapshot.ts';
// Loaded before the first test, see `renderApp`.
import '../chat/session-page.tsx';
import '../new-chat/new-chat-page.tsx';

const ORG = '/api/v1/orgs/acme';
const UPLOAD = `POST ${ORG}/attachments`;
const CREATE = `POST ${ORG}/sessions`;
const [example] = sessions(Date.now());
if (!example) throw new Error('no example session');
const session: Session = { ...example, harness: 'fake', machine: machine(Date.now()) };
const path = `${ORG}/sessions/${session.id}`;
const MESSAGES = `POST ${path}/messages`;
const uuid = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const ACCEPTED = { messageId: uuid(101), turnId: uuid(1) };

const file = (name = 'chart.png', type = 'image/png', size = 3) =>
  new File([new Uint8Array(size)], name, { type });
const attachment = (number: number, name = 'chart.png'): Attachment => ({
  ...{ id: uuid(number), name, mediaType: 'image/png', bytes: 2_048, width: 640, height: 400 },
});

/** Gives every upload the next number. */
function uploads() {
  let count = 200;
  return ({ query }: RecordedCall) =>
    Response.json(attachment(++count, query.get('name') ?? ''), { status: 201 });
}

function serverWith(images: Partial<HarnessModelsView['images']> = {}) {
  const views = harnessModels().map((view) => ({ ...view, images: { ...view.images, ...images } }));
  return answerSettings(new FakeServer())
    .on(MODELS, () => page(views))
    .on(UPLOAD, uploads())
    .on(`GET ${ORG}/sessions`, () => page([listed(session)]))
    .on(`GET ${ORG}/projects`, () => page(projects(0)))
    .on(`GET ${ORG}/session-defaults`, () => Response.json(SESSION_DEFAULTS))
    .on(`GET ${path}`, () => Response.json(session))
    .on(`GET ${path}/connectors`, () => page([]))
    .on(`GET ${path}/secret-bindings`, () => page([]))
    .on(`GET ${path}/access`, () => apiError(403, 'forbidden'))
    .on(MESSAGES, () => Response.json(ACCEPTED, { status: 202 }));
}

async function openChat(
  server = serverWith(),
  { messages = [], ...rest }: Partial<SessionSnapshot> & { messages?: Message[] } = {},
) {
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  const stream = app.streams.at(-1);
  if (!stream) throw new Error('the page opened no stream');
  stream.open();
  const events = messages.map((message) => ({ v: 1, type: 'message.created', message }) as const);
  stream.send(snapshotOf(events, { session, ...rest }));
  await screen.findByRole('button', { name: /^Model:/ });
  return { ...app, server, stream, input: screen.getByRole<HTMLTextAreaElement>('textbox') };
}

const picker = () => screen.getByLabelText<HTMLInputElement>('Images to attach');
const attached = () => screen.queryByRole('list', { name: 'Attached images' });
const names = () =>
  within(attached() ?? document.createElement('div'))
    .queryAllByRole('img')
    .map((image) => image.getAttribute('alt'));
const sendButton = () => screen.getByRole('button', { name: 'Send' });
const ready = () =>
  waitFor(() => {
    expect(screen.queryByText(/^Uploading/)).toBeNull();
    expect(sendButton()).toBeEnabled();
  });
const bodies = (server: FakeServer, route = MESSAGES) => server.callsTo(route).map(({ body }) => body);
const conversation = () => within(screen.getByRole('log', { name: 'Conversation' }));
const paste = (target: Element, files: File[], text = '') =>
  fireEvent.paste(target, { clipboardData: { files, getData: () => text } });
const drag = (type: 'dragOver' | 'drop' | 'dragLeave', files: File[]) =>
  fireEvent[type](document.body, { dataTransfer: { types: ['Files'], files } });

describe('attaching', () => {
  it('uploads what was chosen at once, and sends it with the text', async () => {
    const { server, user, input, container } = await openChat();
    await user.upload(picker(), [file('a.png'), file('b.gif', 'image/gif')]);
    await ready();
    expect(names()).toEqual(['a.png', 'b.gif']);
    expect(input).toHaveFocus();
    expect(await axeViolations(container)).toEqual([]);
    const [upload] = server.callsTo(UPLOAD);
    expect(upload?.query.get('projectId')).toBe(session.projectId);
    expect(upload?.headers.get('content-type')).toBe('application/octet-stream');
    expect(upload?.body).toBeInstanceOf(File);

    await user.type(input, 'Look{Enter}');
    expect(attached()).toBeNull();
    expect(
      conversation()
        .getAllByRole('img')
        .map((image) => image.getAttribute('alt')),
    ).toEqual(['a.png', 'b.gif']);
    await waitFor(() => {
      expect(bodies(server)).toEqual([{ body: 'Look', attachmentIds: [uuid(201), uuid(202)] }]);
    });
  });

  it('sends images without a text, with Enter and with the button', async () => {
    const { server, user, input } = await openChat();
    paste(input, [file()]);
    await ready();
    await user.type(input, '{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toEqual([{ body: '', attachmentIds: [uuid(201)] }]);
    });
    expect(conversation().queryByText(/You said/)).toBeNull();
  });

  it('sends images without a text with the button', async () => {
    const { server, user } = await openChat();
    await user.upload(picker(), file());
    await ready();
    await user.click(sendButton());
    await waitFor(() => {
      expect(bodies(server)).toEqual([{ body: '', attachmentIds: [uuid(201)] }]);
    });
  });

  it('takes pasted images, but lets a text be pasted that also has a picture', async () => {
    const { input } = await openChat();
    const withText = createEvent.paste(input, {
      clipboardData: { files: [file()], getData: () => 'from a table' },
    });
    fireEvent(input, withText);
    expect(withText.defaultPrevented).toBe(false);
    expect(attached()).toBeNull();
    paste(input, [file('image.png')]);
    await ready();
    expect(names()).toEqual(['image.png']);
  });

  it('takes images dropped anywhere on the page', async () => {
    await openChat();
    drag('dragOver', []);
    expect(screen.getByText('Drop the images to attach them')).toBeInTheDocument();
    drag('dragLeave', []);
    expect(screen.queryByText('Drop the images to attach them')).toBeNull();
    // True would mean that the browser opens the file instead of the page.
    expect(drag('drop', [file('dropped.png')])).toBe(false);
    await ready();
    expect(names()).toEqual(['dropped.png']);
  });

  it('removes one, also while it is uploaded, and tells the server', async () => {
    const answer = deferred<Response>();
    const server = serverWith().on(
      `DELETE ${ORG}/attachments/${uuid(201)}`,
      () => new Response(null, { status: 204 }),
    );
    const { user, input } = await openChat(server);
    await user.upload(picker(), file('kept.png'));
    await ready();
    server.on(UPLOAD, () => answer.promise);
    await user.upload(picker(), file('slow.png'));
    expect(screen.getByText('Uploading slow.png')).toBeInTheDocument();
    expect(sendButton()).toBeDisabled();
    await user.type(input, 'x{Enter}');
    expect(bodies(server)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Remove slow.png' }));
    expect(names()).toEqual(['kept.png']);
    expect(sendButton()).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Remove kept.png' }));
    expect(attached()).toBeNull();
    expect(input).toHaveFocus();
    await waitFor(() => {
      expect(server.callsTo(`DELETE ${ORG}/attachments/${uuid(201)}`)).toHaveLength(1);
    });
  });
});

describe('what is wrong with a file', () => {
  it('is said before it is uploaded', async () => {
    const { server, input } = await openChat(serverWith({ maxBytes: 1_024, maxPerMessage: 2 }));
    paste(input, [
      file('notes.txt', 'text/plain'),
      file('icon.svg', 'image/svg+xml'),
      file('big.png', 'image/png', 2_048),
    ]);
    const alert = screen.getByText(/notes\.txt/);
    expect(alert).toHaveTextContent('notes.txt is not a PNG, JPEG, WebP or GIF image.');
    expect(alert).toHaveTextContent('icon.svg is not a PNG, JPEG, WebP or GIF image.');
    expect(alert).toHaveTextContent('big.png has 2 KB. An image can have up to 1 KB.');
    expect(server.callsTo(UPLOAD)).toEqual([]);
    paste(input, [file('1.png'), file('2.png'), file('3.png')]);
    await ready();
    expect(names()).toEqual(['1.png', '2.png']);
    expect(screen.getByText('A message can have up to 2 images.')).toBeInTheDocument();
  });

  it('is said when the server finds it, and keeps the message from being sent', async () => {
    const server = serverWith().on(UPLOAD, () =>
      apiError(415, 'image_type_not_supported', 'this is not a PNG, JPEG, WebP or GIF image'),
    );
    const { user, input, container } = await openChat(server);
    await user.upload(picker(), file('fake.png'));
    expect(await screen.findByText(/fake\.png was not uploaded\. This is not a PNG/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await user.type(input, 'Look{Enter}');
    expect(bodies(server)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Remove fake.png' }));
    await user.type(input, '{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toEqual([{ body: 'Look' }]);
    });
  });

  it('can be solved by another try when only the way there failed', async () => {
    const server = serverWith().on(UPLOAD, () => apiError(503, 'internal', 'The API is restarting.'));
    const { user } = await openChat(server);
    await user.upload(picker(), file());
    const retry = await screen.findByRole('button', { name: 'Retry chart.png' });
    server.on(UPLOAD, uploads());
    await user.click(retry);
    await ready();
    expect(screen.queryByText(/was not uploaded/)).toBeNull();
  });
});

describe('where images cannot be sent', () => {
  it('the button stays, says why, and nothing is added', async () => {
    const { server, user, input, container } = await openChat(serverWith({ accepted: false }));
    const button = screen.getByRole('button', {
      name: 'Attach images. Scripted (development) cannot take images.',
    });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(await axeViolations(container)).toEqual([]);
    await user.click(button);
    paste(input, [file()]);
    expect(screen.getByText('Scripted (development) cannot take images.')).toBeInTheDocument();
    expect(attached()).toBeNull();
    expect(server.callsTo(UPLOAD)).toEqual([]);
  });

  it('the settings can be the reason', async () => {
    await openChat(serverWith({ allowed: false }));
    const name = 'Attach images. The settings do not allow images.';
    expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('a model without them keeps images from being sent until another one is chosen', async () => {
    const { server, user, input, stream } = await openChat();
    await user.upload(picker(), file());
    await ready();
    const inSession = (model: string) => {
      stream.send({ v: 1, type: 'session.updated', session: { ...session, model } });
    };
    inSession('fake-fast');
    expect(
      await screen.findByText(
        'Fake Fast cannot take images. Choose another model. Remove the images to send the message.',
      ),
    ).toBeInTheDocument();
    await user.type(input, 'Look{Enter}');
    expect(bodies(server)).toEqual([]);
    inSession('fake-deep');
    await waitFor(() => {
      expect(sendButton()).toBeEnabled();
    });
    await user.type(input, '{Enter}');
    await waitFor(() => {
      expect(bodies(server)).toHaveLength(1);
    });
  });
});

describe('a sent image', () => {
  const sent = (attachments: Attachment[], body = ''): Message => ({
    ...{ id: uuid(101), seq: 1, role: 'user', body, attachments, turnId: uuid(1) },
    createdAt: new Date().toISOString(),
  });

  it('is small in the conversation and opens larger', async () => {
    const image = attachment(301, 'plan.png');
    const { user, container } = await openChat(serverWith(), { messages: [sent([image], 'See')] });
    const small = conversation().getByRole('img', { name: 'plan.png' });
    expect(small).toHaveAttribute('src', `/images/acme/${session.id}/${image.id}`);
    expect(await axeViolations(container)).toEqual([]);
    const open = screen.getByRole('button', { name: 'Enlarge plan.png' });
    await user.click(open);
    const dialog = await screen.findByRole('dialog', { name: 'plan.png' });
    expect(dialog).toHaveAccessibleDescription('640 × 400 pixels, 2 KB');
    expect(within(dialog).getByRole('img', { name: 'plan.png' })).toBeInTheDocument();
    expect(await axeViolations(dialog)).toEqual([]);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(open).toHaveFocus();
    });
    fireEvent.error(small);
    expect(conversation().getByText('The image could not be loaded.')).toBeInTheDocument();
  });

  it('goes with the message when it is tried again, and is given up with it', async () => {
    const remove = `DELETE ${ORG}/attachments/${uuid(201)}`;
    const server = serverWith()
      .on(MESSAGES, () => apiError(503, 'internal', 'The API is restarting.'))
      .on(remove, () => new Response(null, { status: 204 }));
    const { user } = await openChat(server);
    await user.upload(picker(), file());
    await ready();
    await user.click(sendButton());
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(bodies(server)).toEqual([1, 2].map(() => ({ body: '', attachmentIds: [uuid(201)] })));
    });
    await user.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(conversation().queryByRole('img')).toBeNull();
    await waitFor(() => {
      expect(server.callsTo(remove)).toHaveLength(1);
    });
  });
});

describe('a new chat', () => {
  const open = async (server: FakeServer) => {
    const app = renderApp('/o/acme/new', server);
    await screen.findByRole('button', { name: /^Agent:/ });
    return { ...app, server };
  };

  it('starts a session with images, and what is added meanwhile belongs to it', async () => {
    const answer = deferred<Response>();
    const { server, user, router } = await open(serverWith().on(CREATE, () => answer.promise));
    await user.upload(picker(), file('first.png'));
    await ready();
    expect(server.callsTo(UPLOAD)[0]?.query.get('projectId')).toBe(PROJECT_ID);
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), '{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'first.png' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enlarge first.png' })).toBeInTheDocument();
    await waitFor(() => {
      expect(bodies(server, CREATE)).toMatchObject([{ attachmentIds: [uuid(201)] }]);
    });
    expect(bodies(server, CREATE)[0]).not.toHaveProperty('firstMessage');
    await user.upload(picker(), file('second.png'));
    answer.resolve(Response.json(session, { status: 201 }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(`/o/acme/sessions/${session.id}`);
    });
    expect(await screen.findByRole('log', { name: 'Conversation' })).toBeInTheDocument();
    expect(conversation().getByRole('img', { name: 'first.png' })).toBeInTheDocument();
    expect(names()).toEqual(['second.png']);
  });

  it('gives the images back with the text when it is refused, and keeps them over other pages', async () => {
    const { user } = await open(serverWith().on(CREATE, () => apiError(409, 'quota_exceeded')));
    await user.upload(picker(), file());
    await ready();
    await user.type(await screen.findByRole('textbox', { name: 'Message' }), 'Look{Enter}');
    expect(await screen.findByText('The session was not started')).toBeInTheDocument();
    expect(names()).toEqual(['chart.png']);
    await user.click(screen.getByRole('link', { name: 'All sessions' }));
    await screen.findByRole('heading', { level: 1, name: 'All sessions' });
    await user.click(
      within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'New chat' }),
    );
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('Look');
    expect(names()).toEqual(['chart.png']);
  });
});

it('shows a viewer the images, and nothing to add any', async () => {
  const viewer = { ...ME, activeOrganizationSlug: 'acme' };
  viewer.organizations = ME.organizations.map((organization) => ({ ...organization, role: 'viewer' }));
  const server = serverWith().on('GET /api/v1/me', () => Response.json(viewer));
  const app = renderApp(`/o/acme/sessions/${session.id}`, server);
  await screen.findByRole('heading', { level: 1, name: session.title });
  app.streams.at(-1)?.open();
  app.streams.at(-1)?.send(snapshotOf([], { session }));
  await screen.findAllByText(/Viewers cannot send messages/);
  expect(screen.queryByLabelText('Images to attach')).toBeNull();
  drag('drop', [file()]);
  expect(attached()).toBeNull();
});

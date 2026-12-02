'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, ImagePlus, LoaderCircle, MessageCircle, Send, Smile, X } from 'lucide-react';

import { getAcademyAuthHeader, getStoredAcademySession } from '@/lib/academy-session';
import type { ChatAttachment, ChatMessage } from '@/lib/instructor-chat';

/* ---------------------------------------------------------------------------------------------
   The chat of the instructor space (bottom right): the instructor writes to the team, the team
   answers from the CRM. Emojis, pictures and files; paste or drop a picture to send it.
--------------------------------------------------------------------------------------------- */

const EMOJIS = ['😀', '😄', '😊', '🙂', '😉', '😍', '🤩', '😅', '😂', '🤔', '😎', '🥳', '😢', '😮', '😴', '🙏', '👍', '👎', '👏', '🙌', '💪', '👌', '✌️', '🤝', '❤️', '💜', '✨', '🔥', '🎉', '✅', '❌', '⚠️', '❓', '💡', '📌', '📎', '📚', '🎓', '🎥', '🎤', '💻', '📧', '💰', '⏰', '🚀', '⭐', '👋', '🩺'];

const MAX_BYTES = 10 * 1024 * 1024;

type Pending = { key: number; name: string; uploading: boolean; attachment?: ChatAttachment };

const timeOf = (value: string) => new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayOf = (value: string) => new Date(value).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

// links in a message become clickable
function RichText({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s]+)/g).map((part, index) =>
        /^https?:\/\//.test(part) ? (
          <a key={index} href={part} target="_blank" rel="noopener noreferrer" className="underline">
            {part}
          </a>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

export function InstructorChat() {
  const [open, setOpen] = useState(false);
  const [available, setAvailable] = useState(true);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [unread, setUnread] = useState(0);
  const [text, setText] = useState('');
  const [files, setFiles] = useState<Pending[]>([]);
  const [emojis, setEmojis] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState('');
  const [dragging, setDragging] = useState(false);
  const list = useRef<HTMLDivElement | null>(null);
  const input = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const counter = useRef(0);

  const refresh = useCallback(async (isOpen: boolean) => {
    const session = getStoredAcademySession();
    if (!session) return;
    try {
      const response = await fetch(`/api/academy/instructor/chat${isOpen ? '?open=1' : ''}`, { headers: getAcademyAuthHeader(session), cache: 'no-store' });
      if (!response.ok) return;
      const payload = (await response.json()) as { available: boolean; messages: ChatMessage[]; unread: number };
      setAvailable(payload.available);
      setUnread(payload.unread);
      if (isOpen) setMessages(payload.messages);
    } catch {
      // no connection: tried again at the next turn
    }
  }, []);

  // the link in the email opens the chat
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get('chat') === 'open') setOpen(true);
  }, []);

  // look for new messages: often while the window is open, now and then when closed
  useEffect(() => {
    void refresh(open);
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refresh(open);
    }, open ? 4000 : 30000);
    return () => window.clearInterval(id);
  }, [open, refresh]);

  // stay at the last message
  const lastId = messages[messages.length - 1]?.id;
  useEffect(() => {
    if (open && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lastId, open]);

  async function addFiles(selected: File[]) {
    const session = getStoredAcademySession();
    if (!session) return;
    setProblem('');
    for (const file of selected.slice(0, 5 - files.length)) {
      if (file.size > MAX_BYTES) {
        setProblem(`"${file.name}" is bigger than 10 MB.`);
        continue;
      }
      const key = (counter.current += 1);
      const fileName = file.name || `picture.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
      setFiles((current) => [...current, { key, name: fileName, uploading: true }]);
      try {
        const prepared = await fetch('/api/academy/instructor/chat/upload', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...getAcademyAuthHeader(session) },
          body: JSON.stringify({ fileName, size: file.size }),
        });
        const payload = (await prepared.json()) as { signedUrl?: string; publicUrl?: string; message?: string };
        if (!prepared.ok || !payload.signedUrl || !payload.publicUrl) throw new Error(payload.message || 'The file could not be sent.');
        const sent = await fetch(payload.signedUrl, { method: 'PUT', headers: { 'content-type': file.type || 'application/octet-stream' }, body: file });
        if (!sent.ok) throw new Error('The file could not be sent.');
        const attachment = { name: fileName, url: payload.publicUrl, type: file.type, size: file.size };
        setFiles((current) => current.map((item) => (item.key === key ? { ...item, uploading: false, attachment } : item)));
      } catch (error) {
        setFiles((current) => current.filter((item) => item.key !== key));
        setProblem(error instanceof Error ? error.message : 'The file could not be sent.');
      }
    }
  }

  async function send() {
    const session = getStoredAcademySession();
    const attachments = files.flatMap((item) => (item.attachment ? [item.attachment] : []));
    if (!session || sending || files.some((item) => item.uploading) || (!text.trim() && attachments.length === 0)) return;
    setSending(true);
    setProblem('');
    try {
      const response = await fetch('/api/academy/instructor/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...getAcademyAuthHeader(session) },
        body: JSON.stringify({ body: text, attachments }),
      });
      const payload = (await response.json().catch(() => ({}))) as { message?: string; message_sent?: ChatMessage };
      if (!response.ok || !payload.message_sent) {
        setProblem(payload.message || 'Your message could not be sent.');
        return;
      }
      setMessages((current) => [...current, payload.message_sent as ChatMessage]);
      setText('');
      setFiles([]);
      setEmojis(false);
      input.current?.focus();
    } catch {
      setProblem('No connection. Your message is still here, try again.');
    } finally {
      setSending(false);
    }
  }

  const ready = !sending && !files.some((item) => item.uploading) && Boolean(text.trim() || files.length);

  return (
    <>
      {open ? (
        <div
          role="dialog"
          aria-label="Chat with our team"
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            void addFiles(Array.from(event.dataTransfer.files));
          }}
          className={`fixed bottom-[136px] right-3 z-[90] flex h-[min(560px,calc(100vh-160px))] w-[min(390px,calc(100vw-24px))] flex-col overflow-hidden rounded-3xl border bg-white shadow-2xl sm:right-5 ${dragging ? 'border-[#7c3aed] ring-4 ring-[#7c3aed]/20' : 'border-[#e4ddf4]'}`}
        >
          <div className="flex items-center gap-3 bg-gradient-to-r from-[#3b0764] to-[#7c3aed] px-4 py-3.5 text-white">
            <span className="flex size-10 items-center justify-center rounded-full bg-white/15">
              <MessageCircle className="size-5" aria-hidden="true" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-black">Chat with our team</span>
              <span className="block text-[11px] leading-4 text-[#e2d8ff]">If you are away when we answer, we email you.</span>
            </span>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close the chat" className="rounded-full p-1.5 hover:bg-white/15">
              <X className="size-5" />
            </button>
          </div>

          <div ref={list} className="flex-1 space-y-2 overflow-y-auto bg-[#f8f7fc] px-3 py-3">
            {!available ? (
              <p className="p-6 text-center text-sm text-[#6e687d]">The chat is not available yet. Please write to contacts@easymedicaldevice.com.</p>
            ) : messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <span className="text-4xl">👋</span>
                <p className="text-sm font-black text-[#191625]">Hello! How can we help you?</p>
                <p className="text-xs leading-5 text-[#6e687d]">Write your message below. You can add emojis, pictures and files.</p>
              </div>
            ) : (
              messages.map((message, index) => {
                const mine = message.sender === 'instructor';
                const newDay = index === 0 || dayOf(messages[index - 1].created_at) !== dayOf(message.created_at);
                return (
                  <div key={message.id}>
                    {newDay ? <p className="py-1 text-center text-[10px] font-bold uppercase tracking-wider text-[#8e879f]">{dayOf(message.created_at)}</p> : null}
                    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                      <div className="max-w-[82%]">
                        {!mine ? <p className="mb-0.5 ml-1 text-[11px] font-bold text-[#7c3aed]">{message.sender_name || 'Academy team'}</p> : null}
                        <div className={`rounded-2xl px-3.5 py-2 text-sm leading-6 shadow-sm ${mine ? 'rounded-br-md bg-[#7c3aed] text-white' : 'rounded-bl-md border border-[#ece8f7] bg-white text-[#191625]'}`}>
                          {message.attachments?.map((file) =>
                            file.type.startsWith('image/') ? (
                              <a key={file.url} href={file.url} target="_blank" rel="noopener noreferrer" className="my-1 block">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={file.url} alt={file.name} className="max-h-48 w-auto rounded-xl" />
                              </a>
                            ) : (
                              <a key={file.url} href={file.url} target="_blank" rel="noopener noreferrer" className={`my-1 flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold ${mine ? 'bg-white/15' : 'bg-[#f4f0ff] text-[#6d28d9]'}`}>
                                <FileText className="size-4 shrink-0" aria-hidden="true" /> <span className="truncate">{file.name}</span>
                              </a>
                            ),
                          )}
                          {message.body ? <p className="whitespace-pre-wrap break-words"><RichText text={message.body} /></p> : null}
                        </div>
                        <p className={`mt-0.5 text-[10px] text-[#8e879f] ${mine ? 'mr-1 text-right' : 'ml-1'}`}>
                          {timeOf(message.created_at)}
                          {mine && message.read_at ? ' · Seen' : ''}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {files.length > 0 ? (
            <div className="flex flex-wrap gap-2 border-t border-[#ece8f7] bg-white px-3 pt-2">
              {files.map((item) => (
                <span key={item.key} className="flex items-center gap-1.5 rounded-lg bg-[#f4f0ff] py-1 pl-2 pr-1 text-xs font-bold text-[#4c1d95]">
                  {item.uploading ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : item.attachment?.type.startsWith('image/') ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.attachment.url} alt="" className="size-6 rounded object-cover" />
                  ) : (
                    <FileText className="size-3.5" aria-hidden="true" />
                  )}
                  <span className="max-w-[120px] truncate">{item.name}</span>
                  <button type="button" onClick={() => setFiles((current) => current.filter((other) => other.key !== item.key))} aria-label={`Remove ${item.name}`} className="rounded p-0.5 hover:bg-white">
                    <X className="size-3.5" />
                  </button>
                </span>
              ))}
            </div>
          ) : null}

          {problem ? <p className="bg-white px-3 pt-2 text-xs font-semibold text-[#c0264b]">{problem}</p> : null}

          {emojis ? (
            <div className="grid max-h-36 grid-cols-8 gap-1 overflow-y-auto border-t border-[#ece8f7] bg-white p-2">
              {EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => {
                    setText((current) => current + emoji);
                    input.current?.focus();
                  }}
                  className="rounded-lg py-1 text-xl hover:bg-[#f4f0ff]"
                >
                  {emoji}
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex items-end gap-1.5 border-t border-[#ece8f7] bg-white p-2.5">
            <button type="button" onClick={() => setEmojis((value) => !value)} aria-label="Emojis" className={`rounded-full p-2 hover:bg-[#f4f0ff] ${emojis ? 'text-[#7c3aed]' : 'text-[#6e687d]'}`}>
              <Smile className="size-5" />
            </button>
            <button type="button" onClick={() => picker.current?.click()} aria-label="Add a picture or a file" className="rounded-full p-2 text-[#6e687d] hover:bg-[#f4f0ff]">
              <ImagePlus className="size-5" />
            </button>
            <input
              ref={picker}
              type="file"
              multiple
              accept="image/*,.pdf,.docx,.xlsx,.pptx,.zip,.txt"
              className="hidden"
              onChange={(event) => {
                void addFiles(Array.from(event.target.files || []));
                event.target.value = '';
              }}
            />
            <textarea
              ref={input}
              value={text}
              rows={1}
              maxLength={4000}
              placeholder="Write a message..."
              onChange={(event) => setText(event.target.value)}
              onPaste={(event) => {
                const pasted = Array.from(event.clipboardData.files);
                if (pasted.length > 0) {
                  event.preventDefault();
                  void addFiles(pasted);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  void send();
                }
              }}
              className="max-h-28 min-h-10 flex-1 resize-none rounded-2xl border border-[#e4ddf4] bg-[#f8f7fc] px-3.5 py-2 text-sm leading-6 outline-none [field-sizing:content] focus:border-[#7c3aed]"
            />
            <button type="button" onClick={() => void send()} disabled={!ready} aria-label="Send" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-[#7c3aed] text-white transition hover:bg-[#6d31dc] disabled:opacity-40">
              {sending ? <LoaderCircle className="size-4 animate-spin" /> : <Send className="size-4" />}
            </button>
          </div>
        </div>
      ) : null}

      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={open ? 'Close the chat' : 'Open the chat with our team'}
        className="fixed bottom-[72px] right-3 z-[90] flex size-14 items-center justify-center rounded-full bg-gradient-to-br from-[#7c3aed] to-[#5b21b6] text-white shadow-xl transition hover:scale-105 sm:right-5"
      >
        {open ? <X className="size-6" /> : <MessageCircle className="size-6" />}
        {!open && unread > 0 ? (
          <span className="absolute -right-1 -top-1 flex h-6 min-w-6 items-center justify-center rounded-full border-2 border-white bg-[#e11d48] px-1 text-xs font-black">{unread}</span>
        ) : null}
      </button>
    </>
  );
}

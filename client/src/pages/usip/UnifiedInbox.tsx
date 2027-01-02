/**
 * The live chats from the LinkedIn, WhatsApp and other accounts connected
 * through Unipile: read a thread and reply in it.
 *
 * Since 2026-11-07 (audit 2026-10-20, F25) /unified-inbox redirects to the one
 * reply workspace's Social tab (/v2/inbox?tab=social&view=chats), which
 * renders SocialChatsPanel from this file. The page wrapper stays for a
 * one-line undo of the redirect.
 */
import { accentText, accentFill } from "@/lib/accentFill";
import { useState, useRef, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import { invalidateTaskReads } from "@/lib/entityCache";
import { draftSent, keptDraft, useKeptDraft } from "@/lib/keptDrafts";
import { Shell, PageHeader } from "@/components/usip/Shell";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import {
  Inbox,
  Send,
  Search,
  RefreshCw,
  Loader2,
  MessageSquare,
  Filter,
  Plug,
  ChevronRight,
  ArrowLeft,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Link } from "wouter";
import { FailedLoadsBanner } from "@/components/usip/QueryState";

// ─── Provider color map ───────────────────────────────────────────────────────

const PROVIDER_COLORS: Record<string, string> = {
  LINKEDIN:  "#0A66C2",
  WHATSAPP:  "#25D366",
  INSTAGRAM: "#E1306C",
  MESSENGER: "#0084FF",
  TELEGRAM:  "#2AABEE",
  TWITTER:   "#000000",
  MICROSOFT: "#0078D4",
  IMAP:      "#6B7280",
};

const PROVIDER_LABELS: Record<string, string> = {
  LINKEDIN:  "LinkedIn",
  WHATSAPP:  "WhatsApp",
  INSTAGRAM: "Instagram",
  MESSENGER: "Messenger",
  TELEGRAM:  "Telegram",
  TWITTER:   "X",
  MICROSOFT: "Outlook",
  IMAP:      "Email",
};

const PROVIDER_EMOJI: Record<string, string> = {
  LINKEDIN:  "💼",
  WHATSAPP:  "💬",
  INSTAGRAM: "📸",
  MESSENGER: "💙",
  TELEGRAM:  "✈️",
  TWITTER:   "𝕏",
  MICROSOFT: "📨",
  IMAP:      "📮",
};

function ProviderBadge({ provider }: { provider: string }) {
  const color = PROVIDER_COLORS[provider] ?? "#6B7280";
  const label = PROVIDER_LABELS[provider] ?? provider;
  const emoji = PROVIDER_EMOJI[provider] ?? "📩";
  return (
    <span
      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium"
      style={accentFill(color)}
    >
      {emoji} {label}
    </span>
  );
}

// ─── Chat list item ───────────────────────────────────────────────────────────

interface ChatItem {
  id: string;
  account_id: string;
  provider: string;
  name?: string;
  unread_count?: number;
  last_message?: { text?: string; created_at?: string };
  attendees?: Array<{ id: string; name?: string }>;
}

function ChatListItem({
  chat,
  selected,
  draft,
  onClick,
}: {
  chat: ChatItem;
  selected: boolean;
  /** A reply started here and not sent. */
  draft: string;
  onClick: () => void;
}) {
  const initials = (chat.name ?? "?")
    .split(" ")
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  return (
    <button
      onClick={onClick}
      className={`w-full flex items-start gap-3 p-3 rounded-lg text-left transition-colors ${
        selected ? "bg-violet-500/15 border border-violet-500/30" : "hover:bg-muted/50"
      }`}
    >
      <Avatar className="h-10 w-10 flex-shrink-0">
        <AvatarFallback
          style={{ backgroundColor: PROVIDER_COLORS[chat.provider] + "30", color: accentText(PROVIDER_COLORS[chat.provider] ?? "") }}
        >
          {initials}
        </AvatarFallback>
      </Avatar>
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-sm truncate">{chat.name ?? "Unknown"}</span>
          {chat.unread_count ? (
            <Badge className="bg-violet-500 text-white text-xs h-5 min-w-5 flex items-center justify-center">
              {chat.unread_count}
            </Badge>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground truncate mt-0.5">
          {draft.trim() ? <><span className="font-medium text-foreground">Draft:</span> {draft}</> : chat.last_message?.text ?? "No messages yet"}
        </p>
        <div className="flex items-center gap-2 mt-1">
          <ProviderBadge provider={chat.provider} />
          {chat.last_message?.created_at && (
            <span className="text-xs text-muted-foreground">
              {new Date(chat.last_message.created_at).toLocaleDateString()}
            </span>
          )}
        </div>
      </div>
    </button>
  );
}

// ─── Message bubble ───────────────────────────────────────────────────────────

interface MessageItem {
  id: string;
  text?: string;
  is_sender: boolean;
  sender_name?: string;
  created_at: string;
  provider: string;
}

function MessageBubble({ msg }: { msg: MessageItem }) {
  const color = PROVIDER_COLORS[msg.provider] ?? "#6B7280";
  return (
    <div className={`flex ${msg.is_sender ? "justify-end" : "justify-start"} mb-3`}>
      <div
        className={`max-w-[70%] rounded-2xl px-4 py-2 ${
          msg.is_sender
            ? "rounded-br-sm"
            : "bg-muted text-foreground rounded-bl-sm"
        }`}
        style={msg.is_sender ? accentFill(color) : {}}
      >
        {!msg.is_sender && (
          <p className="text-xs font-semibold mb-1" style={{ color: accentText(color) }}>
            {msg.sender_name ?? "Contact"}
          </p>
        )}
        <p className="text-sm whitespace-pre-wrap">{msg.text ?? "(no text)"}</p>
        <p className={`text-xs mt-1 ${msg.is_sender ? "text-white/70" : "text-muted-foreground"}`}>
          {new Date(msg.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </p>
      </div>
    </div>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────

/** Retired page wrapper (F25): the redirect sends /unified-inbox to the reply workspace. */
export default function UnifiedInbox() {
  return (
    <Shell title="Unified Inbox">
      <PageHeader
        title="Unified Inbox"
        description="Your LinkedIn, WhatsApp and other social conversations from the accounts you connected, in one list. Read a thread and reply from here. Email replies are in Conversations and My Mailbox."
        pageKey="unified-inbox"
        icon={<Inbox className="size-5" />}
      >
        <Link href="/v2/settings/connected-accounts">
          <Button variant="outline" size="sm">
            <Plug className="h-4 w-4 mr-2" />
            Manage Accounts
          </Button>
        </Link>
      </PageHeader>
      {/* A failed load says so instead of showing an empty page (audit X1.6). */}
      <div className="px-4 md:px-6 pt-2 empty:hidden"><FailedLoadsBanner /></div>
      <SocialChatsPanel className="h-[calc(100vh-140px)]" />
    </Shell>
  );
}

/** The chats and the thread, sized by the caller (the page, or the reply workspace's Social tab). */
export function SocialChatsPanel({ className }: { className?: string }) {
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [search, setSearch] = useState("");
  const [selectedChat, setSelectedChat] = useState<ChatItem | null>(null);
  // One unfinished reply per chat: a single one followed you into the next person's chat.
  const [replyText, setReplyText] = useKeptDraft(`chat:${selectedChat?.id ?? ""}`);
  const [isSending, setIsSending] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const { data: accounts = [] } = trpc.unipile.listConnectedAccounts.useQuery();
  const {
    data: inboxData,
    isLoading: inboxLoading,
    refetch: refetchInbox,
  } = trpc.unipile.getInbox.useQuery({
    provider: providerFilter === "all" ? undefined : providerFilter,
    limit: 30,
  });

  const {
    data: messagesData,
    isLoading: messagesLoading,
    refetch: refetchMessages,
  } = trpc.unipile.getChatMessages.useQuery(
    { chatId: selectedChat?.id ?? "", limit: 50 },
    { enabled: !!selectedChat },
  );

  const utils = trpc.useUtils();
  const sendMsg = trpc.unipile.sendMessage.useMutation({
    onSuccess: (_r, sent) => {
      draftSent(`chat:${sent.chatId}`, sent.text);
      refetchMessages();
      refetchInbox();
      // What they asked here is answered, and the task to answer it done.
      void invalidateTaskReads(utils);
    },
    onError: (err) => toast.error("Failed to send", { description: err.message }),
  });

  // Opening an unread chat marks it read at the VENDOR (LinkedIn/WhatsApp),
  // so the unread state stays consistent with the native app. Best-effort —
  // unsupported providers just keep their badge until read natively.
  const markRead = trpc.unipile.setChatRead.useMutation({
    onSuccess: () => refetchInbox(),
    meta: { silentError: true },
  });
  const openChat = (chat: ChatItem) => {
    setSelectedChat(chat);
    if (chat.unread_count && chat.account_id) {
      markRead.mutate({ unipileAccountId: chat.account_id, chatId: chat.id, read: true });
    }
  };

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messagesData]);

  const chats: ChatItem[] = (inboxData?.chats as ChatItem[]) ?? [];
  const filteredChats = chats.filter((c) =>
    search ? (c.name ?? "").toLowerCase().includes(search.toLowerCase()) : true,
  );

  const messages: MessageItem[] = ((messagesData?.items as MessageItem[]) ?? []).slice().reverse();

  const handleSend = async () => {
    if (!replyText.trim() || !selectedChat) return;
    const account = accounts.find((a) => a.unipileAccountId === selectedChat.account_id);
    if (!account) {
      toast.error("Account not found");
      return;
    }
    setIsSending(true);
    try {
      await sendMsg.mutateAsync({
        chatId: selectedChat.id,
        unipileAccountId: selectedChat.account_id,
        text: replyText.trim(),
      });
    } catch {
      // The mutation's onError has already said why; without this catch the
      // rejection went unhandled (audit 2026-10-20, O54). The text is kept.
    } finally {
      setIsSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      handleSend();
    }
  };

  // Available providers from connected accounts
  const connectedProviders = [...new Set(accounts.map((a) => a.provider))];

  return (
    <>
      {accounts.length === 0 ? (
        <div className="flex flex-col items-center justify-center h-96 gap-4 p-6">
          <div className="h-16 w-16 rounded-full bg-violet-500/10 flex items-center justify-center">
            <Inbox className="h-8 w-8 text-violet-500" />
          </div>
          <div className="text-center">
            <h3 className="font-semibold text-lg">No accounts connected</h3>
            <p className="text-muted-foreground text-sm mt-1">
              Connect your LinkedIn, email, or messaging accounts to see your unified inbox.
            </p>
          </div>
          <Link href="/v2/settings/connected-accounts">
            <Button className="bg-violet-600 hover:bg-violet-700 text-white">
              <Plug className="h-4 w-4 mr-2" />
              Connect Accounts
            </Button>
          </Link>
        </div>
      ) : (
        <div className={cn("flex overflow-hidden", className)}>
          {/* ── Left panel: chat list ── */}
          {/* min-h-0 on both flex-col panes below is critical: without it,
              the inner ScrollArea (flex-1) gets implicit min-height:auto
              and grows to fit content instead of constraining to the
              viewport — same flexbox trap the Email Builder hit. */}
          <div className={cn("w-full md:w-80 flex-shrink-0 border-r flex-col min-h-0", selectedChat ? "hidden md:flex" : "flex")}>
            {/* Filters */}
            <div className="p-3 border-b space-y-2 shrink-0">
              <div className="relative flex items-center gap-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                <Input aria-label="Search conversations"
                  placeholder="Search conversations..."
                  className="pl-9 h-8 text-sm"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <Button variant="ghost" size="icon" className="size-8 shrink-0" aria-label="Refresh conversations" onClick={() => refetchInbox()}>
                  <RefreshCw className="h-4 w-4" />
                </Button>
              </div>
              <Select value={providerFilter} onValueChange={setProviderFilter}>
                <SelectTrigger className="h-8 text-sm">
                  <Filter className="h-3 w-3 mr-2" />
                  <SelectValue placeholder="All channels" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All channels</SelectItem>
                  {connectedProviders.map((p) => (
                    <SelectItem key={p} value={p}>
                      {PROVIDER_EMOJI[p]} {PROVIDER_LABELS[p] ?? p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Chat list */}
            <ScrollArea className="flex-1 min-h-0">
              <div className="p-2 space-y-1">
                {(inboxData?.failed?.length ?? 0) > 0 && (
                  <div role="status" className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                    Couldn&rsquo;t read {inboxData!.failed.join(" and ")}. Its conversations are missing from this list.{" "}
                    <button type="button" className="underline" onClick={() => refetchInbox()}>Try again</button>
                  </div>
                )}
                {inboxLoading ? (
                  <div className="flex items-center justify-center h-20">
                    <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                  </div>
                ) : filteredChats.length === 0 ? (
                  <div className="text-center py-8 text-muted-foreground text-sm">
                    <MessageSquare className="h-8 w-8 mx-auto mb-2 opacity-40" />
                    No conversations yet
                  </div>
                ) : (
                  filteredChats.map((chat) => (
                    <ChatListItem
                      key={chat.id}
                      chat={chat}
                      selected={selectedChat?.id === chat.id}
                      draft={selectedChat?.id === chat.id ? "" : keptDraft(`chat:${chat.id}`)}
                      onClick={() => openChat(chat)}
                    />
                  ))
                )}
              </div>
            </ScrollArea>
          </div>

          {/* ── Right panel: message thread ── */}
          <div className={cn("flex-1 min-w-0 flex-col min-h-0", selectedChat ? "flex" : "hidden md:flex")}>
            {selectedChat ? (
              <>
                {/* Thread header */}
                <div className="p-4 border-b flex items-center justify-between gap-2 shrink-0">
                  <div className="flex min-w-0 items-center gap-3">
                    <Button variant="ghost" size="icon" className="md:hidden -ml-2 size-8 shrink-0" aria-label="Back to conversations" onClick={() => setSelectedChat(null)}>
                      <ArrowLeft className="size-4" />
                    </Button>
                    <Avatar className="h-9 w-9">
                      <AvatarFallback
                        style={{
                          backgroundColor: PROVIDER_COLORS[selectedChat.provider] + "30",
                          color: accentText(PROVIDER_COLORS[selectedChat.provider] ?? ""),
                        }}
                      >
                        {(selectedChat.name ?? "?").slice(0, 2).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <div>
                      <p className="font-semibold text-sm">{selectedChat.name ?? "Unknown"}</p>
                      <ProviderBadge provider={selectedChat.provider} />
                    </div>
                  </div>
                  <Button aria-label="Refresh" variant="ghost" size="sm" onClick={() => refetchMessages()}>
                    <RefreshCw className="h-4 w-4" />
                  </Button>
                </div>

                {/* Messages */}
                <ScrollArea className="flex-1 min-h-0 p-4">
                  {messagesLoading ? (
                    <div className="flex items-center justify-center h-20">
                      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      No messages in this conversation yet
                    </div>
                  ) : (
                    messages.map((msg) => (
                      <MessageBubble
                        key={msg.id}
                        msg={{ ...msg, provider: selectedChat.provider }}
                      />
                    ))
                  )}
                  <div ref={messagesEndRef} />
                </ScrollArea>

                {/* Reply composer */}
                <div className="p-4 border-t shrink-0">
                  <div className="flex gap-2 items-end">
                    <div className="flex-1">
                      {/* Plain text: LinkedIn, WhatsApp and the rest show a message as typed,
                          so an email editor's markup reached the person as "<p>…</p>". */}
                      <Textarea
                        aria-label={`Message to ${selectedChat.name ?? "this person"}`}
                        value={replyText}
                        onChange={(e) => setReplyText(e.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder="Type a message…"
                        maxLength={4000}
                        className="min-h-[60px] max-h-[200px] text-sm"
                      />
                    </div>
                    <Button aria-label="Send"
                      onClick={handleSend}
                      disabled={!replyText.trim() || isSending}
                      className="h-10 px-4"
                      style={{ backgroundColor: PROVIDER_COLORS[selectedChat.provider] }}
                    >
                      {isSending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Sending via {PROVIDER_LABELS[selectedChat.provider] ?? selectedChat.provider}
                  </p>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground">
                <MessageSquare className="h-12 w-12 opacity-30" />
                <p className="text-sm">Select a conversation to start messaging</p>
                <p className="text-xs opacity-60">← Pick from the list on the left</p>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

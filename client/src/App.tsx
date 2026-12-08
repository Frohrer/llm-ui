import { Switch, Route, Redirect } from "wouter";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "./lib/queryClient";
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { useUser } from "@/hooks/use-user";
import Home from "@/pages/home";
import StatsPage from "@/pages/stats";
import PiiPage from "@/pages/pii";
import CustomToolsPage from "@/pages/custom-tools";
import MemoryPage from "@/pages/memory";
import CredentialsPage from "@/pages/credentials";
import VoiceChat from "@/pages/voice-chat";
import KnowledgePage from "@/pages/knowledge";
import CronclawPage, { CronclawAsksPage, CronclawChatListPage } from "@/pages/cronclaw";
import CronclawRunPage from "@/pages/cronclaw-run";
import CronclawChatPage from "@/pages/cronclaw-chat";
import { CronclawRunsPage, CronclawTaskEditPage, CronclawTaskPage, CronclawTasksPage } from "@/pages/cronclaw-tasks";
import { CronclawCredentialsPage, CronclawInstructionsPage, CronclawRulesPage } from "@/pages/cronclaw-settings";
import { CronclawPromptPage, CronclawPromptsPage, CronclawSettingsPage } from "@/pages/cronclaw-config";
import NotFound from "@/pages/not-found";
import AuthPage from "@/pages/auth";

function Router() {
  const { user, isLoading } = useUser();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <div className="loading-dots text-muted-foreground text-2xl">
          <span>.</span><span>.</span><span>.</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <AuthPage />;
  }

  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/stats">{user.is_admin ? <StatsPage /> : <Home />}</Route>
      <Route path="/pii">{user.is_admin ? <PiiPage /> : <Home />}</Route>
      <Route path="/custom-tools" component={CustomToolsPage} />
      <Route path="/memory" component={MemoryPage} />
      <Route path="/credentials" component={CredentialsPage} />
      <Route path="/voice-chat" component={VoiceChat} />
      <Route path="/voice-chat/:id" component={VoiceChat} />
      <Route path="/knowledge" component={KnowledgePage} />
      <Route path="/cronclaw" component={CronclawPage} />
      <Route path="/cronclaw/chat" component={CronclawChatListPage} />
      <Route path="/cronclaw/asks" component={CronclawAsksPage} />
      <Route path="/cronclaw/tasks" component={CronclawTasksPage} />
      <Route path="/cronclaw/tasks/:id/edit">{(p) => <CronclawTaskEditPage id={p.id} />}</Route>
      <Route path="/cronclaw/tasks/:id">{(p) => <CronclawTaskPage id={p.id} />}</Route>
      <Route path="/cronclaw/runs" component={CronclawRunsPage} />
      <Route path="/cronclaw/credentials" component={CronclawCredentialsPage} />
      <Route path="/cronclaw/keys"><Redirect to="/cronclaw/credentials" /></Route>
      <Route path="/cronclaw/hosts"><Redirect to="/cronclaw/credentials" /></Route>
      <Route path="/cronclaw/rules" component={CronclawRulesPage} />
      <Route path="/cronclaw/instructions" component={CronclawInstructionsPage} />
      <Route path="/cronclaw/prompts" component={CronclawPromptsPage} />
      <Route path="/cronclaw/prompts/:name">{(p) => <CronclawPromptPage name={p.name} />}</Route>
      <Route path="/cronclaw/settings" component={CronclawSettingsPage} />
      <Route path="/cronclaw/runs/:id" component={CronclawRunPage} />
      <Route path="/cronclaw/chat/:id" component={CronclawChatPage} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  return (
    <ThemeProvider defaultTheme="system" storageKey="chat-ui-theme">
      <QueryClientProvider client={queryClient}>
        <Router />
        <Toaster />
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
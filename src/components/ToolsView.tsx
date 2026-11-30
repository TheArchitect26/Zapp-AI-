import {
  ArrowRight,
  BarChart3,
  Briefcase,
  Code2,
  FileSearch,
  FileUser,
  Globe,
  Menu,
  PenTool,
} from 'lucide-react';
import type { ToolDefinition } from '../types';

interface ToolsViewProps {
  onOpenMobileMenu: () => void;
  tools: ToolDefinition[];
  onLaunchTool: (tool: ToolDefinition, prompt?: string) => void;
}

const TOOL_ICONS: Record<string, typeof PenTool> = {
  'ai-writer': PenTool,
  'research-assistant': Globe,
  'document-analyst': FileSearch,
  'business-plan-builder': Briefcase,
  'cv-builder': FileUser,
  'data-analyst': BarChart3,
  'coding-assistant': Code2,
};

export function ToolsView({ onOpenMobileMenu, tools, onLaunchTool }: ToolsViewProps) {
  return (
    <div className="flex h-full flex-1 flex-col min-w-0 bg-zinc-50 dark:bg-[#09090B]">
      <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-[#09090B] px-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden inline-flex h-11 w-11 items-center justify-center rounded-lg text-zinc-600 dark:text-zinc-300"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
            AI Tools
          </h1>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-6xl space-y-6">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-50">
              Specialized AI Workflows
            </h2>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400 max-w-2xl">
              Each tool configures Zapp AI with dedicated system workflows, South African context retrieval, and the optimal model preset while sharing your unified chat history and documents.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {tools.map((tool) => {
              const Icon = TOOL_ICONS[tool.id] || PenTool;
              return (
                <div
                  key={tool.id}
                  className="flex flex-col justify-between rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111114] p-5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <div className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-zinc-100 dark:bg-zinc-900 text-blue-600 dark:text-blue-400">
                        <Icon className="h-4 w-4" />
                      </div>
                      <span className="text-xs text-zinc-500 dark:text-zinc-400">
                        {tool.category}
                      </span>
                    </div>

                    <h3 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
                      {tool.name}
                    </h3>
                    <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400 leading-relaxed">
                      {tool.description}
                    </p>

                    <div className="mt-4 space-y-1.5">
                      <p className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                        Quick workflows
                      </p>
                      {tool.suggestedInputs.map((sample, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => onLaunchTool(tool, sample)}
                          className="w-full rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-1.5 text-left text-xs text-zinc-700 dark:text-zinc-300 hover:border-blue-500/60 hover:text-blue-600 dark:hover:text-blue-400 transition-colors truncate"
                        >
                          {sample}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onLaunchTool(tool, tool.starterPrompt)}
                    className="mt-5 w-full inline-flex items-center justify-center gap-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 hover:opacity-90 px-4 py-2 text-xs font-medium text-white dark:text-zinc-900 transition-opacity"
                  >
                    <span>Open {tool.name}</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

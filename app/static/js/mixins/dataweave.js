// DataWeave Playground JS Mixin

function dataweaveMixin() {
  return {
    inputEditor: null,
    transformEditor: null,
    outputEditor: null,
    
    aiProvider: null,
    showSettings: false,
    
    isExecuting: false,
    isAiLoading: false,
    aiTaskType: 'dw_generate_transform_from_expected',
    autoRunTransform: true,
    agentAutoRecover: true,
    aiPrompt: '',
    aiError: '',
    aiReasoning: '',

    showInputPane: true,
    showTransformPane: true,
    showOutputPane: true,
    showRightSidebar: false,

    inputFormat: 'JSON',
    outputFormat: 'JSON',

    detectFormat(str) {
      if (!str) return 'JSON';
      const trimmed = str.trim();
      if (trimmed.startsWith('<')) return 'XML';
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'JSON';
      if (trimmed.includes(',') && !trimmed.includes('{')) return 'CSV';
      return 'TXT';
    },

    getModeForFormat(format) {
      switch(format) {
        case 'XML': return 'xml';
        case 'JSON': return {name: 'javascript', json: true};
        default: return 'text/plain';
      }
    },

    currentSessionId: null,
    thinkingSteps: [],
    chatHistory: [],

    seedInput: '{\n  "message": "Hello World"\n}',
    seedTransform: '%dw 2.0\noutput application/json\n---\npayload',

    initDataWeave() {
      if (this._cmInitialized) return;
      this._cmInitialized = true;
      // Initialize CodeMirror instances outside Alpine's reactive proxy to prevent corruption
      window.cmEditors = window.cmEditors || {};
      window.cmEditors.inputEditor = CodeMirror.fromTextArea(document.getElementById('inputEditor'), {
        mode: {name: "javascript", json: true},
        theme: 'material',
        lineNumbers: true,
        tabSize: 2
      });
      
      window.cmEditors.transformEditor = CodeMirror.fromTextArea(document.getElementById('transformEditor'), {
        mode: "javascript", // DW syntax isn't native to CM5, JS is a decent fallback for colors
        theme: 'material',
        lineNumbers: true,
        tabSize: 2
      });
      
      window.cmEditors.outputEditor = CodeMirror.fromTextArea(document.getElementById('outputEditor'), {
        mode: {name: "javascript", json: true},
        theme: 'material',
        lineNumbers: true,
        tabSize: 2
      });

      // Auto-detect format on change
      window.cmEditors.inputEditor.on('change', () => {
        const val = window.cmEditors.inputEditor.getValue();
        const fmt = this.detectFormat(val);
        if (this.inputFormat !== fmt) {
          this.inputFormat = fmt;
          window.cmEditors.inputEditor.setOption('mode', this.getModeForFormat(fmt));
        }
      });

      window.cmEditors.outputEditor.on('change', () => {
        const val = window.cmEditors.outputEditor.getValue();
        const fmt = this.detectFormat(val);
        if (this.outputFormat !== fmt) {
          this.outputFormat = fmt;
          window.cmEditors.outputEditor.setOption('mode', this.getModeForFormat(fmt));
        }
      });

      // Setup watchers to refresh CodeMirror when panes toggle
      this.$watch('showInputPane', () => { setTimeout(() => { window._resizeCM(); }, 350) });
      this.$watch('showTransformPane', () => { setTimeout(() => { window._resizeCM(); }, 350) });
      this.$watch('showOutputPane', () => { setTimeout(() => { window._resizeCM(); }, 350) });
      this.$watch('showRightSidebar', () => {
        if (!this.showRightSidebar) {
           setTimeout(() => { window._resizeCM(); }, 350);
        }
      });
      
      this.$watch('aiTaskType', (newVal) => {
        if (newVal === 'dw_generate_transform_from_expected') {
          this.autoRunTransform = true;
        } else {
          this.autoRunTransform = false;
        }
      });

      // Seed boilerplate
      window.cmEditors.inputEditor.setValue(this.seedInput);
      window.cmEditors.transformEditor.setValue(this.seedTransform);
      
      // Explicit pixel-height sizing — calculate from <main> height minus pane header
      window._resizeCM = function() {
        const main = document.querySelector('main');
        if (!main) return;
        // main has p-3 (12px) padding top and bottom
        const mainPadding = 24; // 12px top + 12px bottom
        const paneHeaderHeight = document.querySelector('#inputEditorWrap')
          ?.previousElementSibling?.offsetHeight || 40;
        const availableHeight = main.clientHeight - mainPadding - paneHeaderHeight - 2; // 2px for border

        if (availableHeight <= 0) return;

        [window.cmEditors.inputEditor, window.cmEditors.transformEditor, window.cmEditors.outputEditor]
          .forEach(editor => {
            editor.setSize(null, availableHeight + 'px');
            editor.refresh();
          });
      };

      // Initial sizing after layout settles
      setTimeout(() => { window._resizeCM(); }, 150);
      // Resize on window resize
      window.addEventListener('resize', () => { window._resizeCM(); });
    },

    clearPane(pane) {
      if (pane === 'input') window.cmEditors.inputEditor.setValue('');
      if (pane === 'transform') window.cmEditors.transformEditor.setValue('');
      if (pane === 'output') window.cmEditors.outputEditor.setValue('');
    },

    copyPane(pane) {
      let content = '';
      if (pane === 'input') content = window.cmEditors.inputEditor.getValue();
      if (pane === 'transform') content = window.cmEditors.transformEditor.getValue();
      if (pane === 'output') content = window.cmEditors.outputEditor.getValue();
      
      navigator.clipboard.writeText(content).then(() => {
        // Optional: show a quick toast or change button text
      });
    },

    downloadPane(pane, filename) {
      let content = '';
      if (pane === 'input') content = window.cmEditors.inputEditor.getValue();
      if (pane === 'transform') content = window.cmEditors.transformEditor.getValue();
      if (pane === 'output') content = window.cmEditors.outputEditor.getValue();

      const blob = new Blob([content], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    },

    async executeTransform() {
      this.isExecuting = true;
      this.aiError = '';
      
      try {
        const res = await fetch('/api/dataweave/transform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            input_payload: window.cmEditors.inputEditor.getValue(),
            transform_script: window.cmEditors.transformEditor.getValue(),
            input_format: this.inputFormat
          })
        });
        
        const data = await res.json();
        if (res.ok && !data.error) {
          window.cmEditors.outputEditor.setValue(data.output || '');
        } else {
          window.cmEditors.outputEditor.setValue(data.error || 'Execution failed.');
        }
      } catch (err) {
        window.cmEditors.outputEditor.setValue('Network error: ' + err.message);
      } finally {
        this.isExecuting = false;
      }
    },

    connectProvider(provider) {
      this.aiProvider = provider;
      if (!this.isConnected()) {
        this.showSettings = true;
      }
    },

    async submitAiPrompt() {
      if (!this.aiPrompt.trim()) return;
      
      const inputVal = window.cmEditors.inputEditor.getValue();
      const transformVal = window.cmEditors.transformEditor.getValue();
      const outputVal = window.cmEditors.outputEditor.getValue();
      const query = this.aiPrompt.trim();

      // UI Validation: Block if both panes are exactly the seed boilerplate
      if (inputVal === this.seedInput && transformVal === this.seedTransform) {
        this.aiError = "Please modify the seed input or transform script before asking the AI. This prevents unnecessary requests using boilerplate data.";
        return;
      }

      this.isAiLoading = true;
      this.aiError = '';
      
      // If no session ID, reset thinking steps. Otherwise just append to it.
      if (!this.currentSessionId) {
        this.thinkingSteps = [];
      }
      this.thinkingSteps.push({ content: query, role: 'user', separator: true });

      this.aiPrompt = ''; // Clear prompt immediately

      const token = this.getActiveToken();
      if (!token) {
        this.aiError = 'Please connect with your AI provider first.';
        this.isAiLoading = false;
        return;
      }

      // Determine the endpoint: first call uses /api/run, followups use /api/followup
      const isFollowup = !!this.currentSessionId;
      const endpoint = isFollowup ? '/api/followup' : '/api/run';

      try {
        let payload;
        if (isFollowup) {
          // FollowupRequest schema
          payload = {
            provider: this.aiProvider,
            session_id: this.currentSessionId,
            query: query,
            feature: this.aiTaskType,
            params: {
              prompt: query,
              input_payload: inputVal,
              transform_script: transformVal,
              expected_output: outputVal,
              input_format: this.inputFormat,
              output_format: this.outputFormat,
              agent_auto_recover: (this.aiTaskType === 'dw_generate_transform_from_expected' && this.agentAutoRecover) ? 'true' : 'false',
            },
            model: this.selectedModel,
            reasoning_effort: this.selectedReasoningEffort || '',
            enabled_skills: this.enabledSkills || [],
          };
        } else {
          // RunRequest schema — use the DW feature builders
          payload = {
            provider: this.aiProvider,
            feature: this.aiTaskType,  // maps to dw_generate_transform_from_input, etc.
            params: {
              prompt: query,
              input_payload: inputVal,
              transform_script: transformVal,
              expected_output: outputVal,
              input_format: this.inputFormat,
              output_format: this.outputFormat,
              agent_auto_recover: (this.aiTaskType === 'dw_generate_transform_from_expected' && this.agentAutoRecover) ? 'true' : 'false',
            },
            model: this.selectedModel,
            reasoning_effort: this.selectedReasoningEffort || '',
            enabled_skills: this.enabledSkills || [],
          };
        }

        const reader = await openStream(endpoint, payload, token);
        let fullText = '';
        let handledCompletion = false;

        for await (const event of iterateSSE(reader)) {
          if (event.type === 'session_id') {
            this.currentSessionId = event.session_id;
          } else if (event.type === 'status') {
             this.thinkingSteps.push({ content: `[Status] ${event.message}`, role: 'system' });
          } else if (event.type === 'execution_error') {
             this.thinkingSteps.push({ content: `⚠️ ${event.message}`, role: 'system' });
          } else if (event.type === 'reasoning_delta' || event.type === 'reasoning') {
             this.aiReasoning += (event.content || '');
             let lastStep = this.thinkingSteps[this.thinkingSteps.length - 1];
             if (lastStep && lastStep.role === 'reasoning') {
                 lastStep.content += (event.content || '');
             } else {
                 this.thinkingSteps.push({ content: event.content || '', role: 'reasoning' });
             }
          } else if (event.type === 'delta') {
             fullText += (event.content || '');
             let lastStep = this.thinkingSteps[this.thinkingSteps.length - 1];
             if (lastStep && lastStep.role === 'assistant') {
                 lastStep.content += (event.content || '');
             } else {
                 this.thinkingSteps.push({ content: event.content || '', role: 'assistant' });
             }
          } else if (event.type === 'done') {
             if (event.session_id) {
               this.currentSessionId = event.session_id;
             }
             this.thinkingSteps.push({ content: `✅ Generation complete!`, role: 'system' });
             this._populatePanesFromResponse(fullText);
             handledCompletion = true;
          } else if (event.type === 'error') {
             this.thinkingSteps.push({ content: `❌ Error: ${event.message}`, role: 'system' });
             this.aiError = event.message;
          }
          this._scrollToBottom();
        }

        // Fallback if 'done' event was missing but we have text
        if (fullText && !this.aiError && !handledCompletion) {
          this.thinkingSteps.push({ content: `✅ Generation complete!`, role: 'system' });
          this._populatePanesFromResponse(fullText);
        }
      } catch (err) {
        this.aiError = 'Network error: ' + err.message;
      } finally {
        this.isAiLoading = false;
        if (!this.aiError && this.autoRunTransform) {
          this.executeTransform();
        }
      }
    },

    _extractCodeBlock(text, language) {
      const pattern = new RegExp('```(?:' + language + ')?\\s*([\\s\\S]*?)```', 'gi');
      let match;
      let lastMatch = null;
      while ((match = pattern.exec(text)) !== null) {
        lastMatch = match;
      }
      return lastMatch ? lastMatch[1].trim() : text.trim();
    },

    _scrollToBottom() {
      setTimeout(() => {
        const container = document.getElementById('chatScrollContainer');
        if (container) {
          container.scrollTop = container.scrollHeight;
        }
      }, 10);
    },

    _populatePanesFromResponse(fullText) {
      if (this.aiTaskType === 'dw_generate_input_from_transform') {
        const code = this._extractCodeBlock(fullText, 'json');
        window.cmEditors.inputEditor.setValue(code);
      } else {
        const code = this._extractCodeBlock(fullText, 'dataweave');
        window.cmEditors.transformEditor.setValue(code);
      }
    },

    getProviderToken() {
      if (this.aiProvider === 'copilot') {
        const user = JSON.parse(localStorage.getItem('oauth_user') || 'null');
        return localStorage.getItem('gh_pat') || (user && user.access_token) || '';
      }
      if (this.aiProvider === 'antigravity') return localStorage.getItem('antigravity_key') || '';
      if (this.aiProvider === 'claude') return localStorage.getItem('claude_key') || '';
      if (this.aiProvider === 'codex') return localStorage.getItem('codex_key') || '';
      return '';
    }
  };
}

// Global attach for appStore init
window.dataweaveMixin = dataweaveMixin;

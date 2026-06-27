// DataWeave Playground JS Mixin

function dataweaveMixin() {
  return {
    inputEditor: null,
    transformEditor: null,
    outputEditor: null,
    
    aiProvider: null,
    showSettings: false,
    dwVersion: '',
    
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

    showAddInputModal: false,
    newInputIdentifier: '',

    inputs: [
      { id: 'payload', format: 'JSON', content: '{\n  "message": "Hello World"\n}' }
    ],
    activeInputId: 'payload',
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

    seedTransform: '%dw 2.0\noutput application/json\n---\npayload',

    initDataWeave() {
      if (this._cmInitialized) return;
      this._cmInitialized = true;
      // Initialize CodeMirror instances outside Alpine's reactive proxy to prevent corruption
      window.cmEditors = window.cmEditors || {};
      window.cmEditors.inputEditor = CodeMirror.fromTextArea(document.getElementById('inputEditor'), {
        mode: {name: "javascript", json: true},
        theme: 'default',
        lineNumbers: true,
        tabSize: 2
      });
      
      window.cmEditors.transformEditor = CodeMirror.fromTextArea(document.getElementById('transformEditor'), {
        mode: "javascript", // DW syntax isn't native to CM5, JS is a decent fallback for colors
        theme: 'default',
        lineNumbers: true,
        tabSize: 2
      });
      
      window.cmEditors.outputEditor = CodeMirror.fromTextArea(document.getElementById('outputEditor'), {
        mode: {name: "javascript", json: true},
        theme: 'default',
        lineNumbers: true,
        tabSize: 2
      });

      // Remove this old $watch for inputFormat
      
      this.$watch('outputFormat', (fmt) => {
        if (window.cmEditors && window.cmEditors.outputEditor) {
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
      window.cmEditors.inputEditor.setValue(this.inputs[0].content);
      window.cmEditors.transformEditor.setValue(this.seedTransform);
      
      // Sync on input format change via proxy watch for active tab
      window.cmEditors.inputEditor.on('change', () => {
         const current = this.inputs.find(i => i.id === this.activeInputId);
         if (current) current.content = window.cmEditors.inputEditor.getValue();
      });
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
    
    switchInputTab(id) {
       this.activeInputId = id;
       const next = this.inputs.find(i => i.id === id);
       if (next && window.cmEditors && window.cmEditors.inputEditor) {
           window.cmEditors.inputEditor.setValue(next.content);
           window.cmEditors.inputEditor.setOption('mode', this.getModeForFormat(next.format));
       }
    },
    
    changeActiveFormat(fmt) {
       const active = this.inputs.find(i => i.id === this.activeInputId);
       if (active) {
           active.format = fmt;
           if (window.cmEditors && window.cmEditors.inputEditor) {
              window.cmEditors.inputEditor.setOption('mode', this.getModeForFormat(fmt));
           }
       }
    },
    
    addInput() {
       this.newInputIdentifier = '';
       this.showAddInputModal = true;
       // Focus input on next tick
       setTimeout(() => {
           const inputEl = document.getElementById('newIdentifierInput');
           if (inputEl) inputEl.focus();
       }, 50);
    },
    
    confirmAddInput() {
       const name = this.newInputIdentifier;
       if (!name || !name.trim()) return;
       const id = name.trim();
       if (this.inputs.some(i => i.id === id)) {
           alert("Identifier already exists!");
           return;
       }
       this.inputs.push({ id, format: 'JSON', content: '{}' });
       this.switchInputTab(id);
       this.showAddInputModal = false;
    },
    
    cancelAddInput() {
       this.showAddInputModal = false;
    },
    
    removeInput(id) {
       if (this.inputs.length <= 1) {
           alert("You must have at least one input.");
           return;
       }
       if (confirm(`Remove input '${id}'?`)) {
           this.inputs = this.inputs.filter(i => i.id !== id);
           if (this.activeInputId === id) {
               this.switchInputTab(this.inputs[0].id);
           }
       }
    },
    
    async checkVersion() {
      try {
        const response = await fetch('/api/version');
        const data = await response.json();
        this.dwVersion = data.dw?.installed || 'not installed';
      } catch (err) {
        console.error('Failed to fetch API version:', err);
        this.dwVersion = 'not installed';
      }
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
        // Ensure active is synced
        const current = this.inputs.find(i => i.id === this.activeInputId);
        if (current && window.cmEditors && window.cmEditors.inputEditor) {
            current.content = window.cmEditors.inputEditor.getValue();
        }

        const res = await fetch('/api/dataweave/transform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            inputs: this.inputs,
            transform_script: window.cmEditors.transformEditor.getValue(),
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
      
      const transformVal = window.cmEditors.transformEditor.getValue();
      const outputVal = window.cmEditors.outputEditor.getValue();
      const query = this.aiPrompt.trim();
      
      const current = this.inputs.find(i => i.id === this.activeInputId);
      if (current && window.cmEditors && window.cmEditors.inputEditor) {
          current.content = window.cmEditors.inputEditor.getValue();
      }

      // UI Validation: Block if both panes are exactly the seed boilerplate
      if (this.inputs.length === 1 && this.inputs[0].content === '{\n  "message": "Hello World"\n}' && transformVal === this.seedTransform) {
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
              inputs: this.inputs,
              transform_script: transformVal,
              expected_output: outputVal,
              output_format: this.outputFormat,
              agent_auto_recover: (this.aiTaskType === 'dw_generate_transform_from_expected' && this.agentAutoRecover) ? 'true' : 'false',
            },
            model: this.selectedModel,
            reasoning_effort: this.selectedReasoningEffort || '',
            enabled_skills: this.enabledSkills || [],
            claude_auth_method: this.claudeAuthMethod,
            claude_bedrock_region: this.claudeBedrockRegion,
            claude_vertex_project: this.claudeVertexProject,
            claude_vertex_region: this.claudeVertexRegion,
            claude_base_url: this.claudeBaseUrl,
            copilot_byok_type: this.copilotByokType,
            copilot_byok_base_url: this.copilotByokBaseUrl,
            copilot_byok_wire_api: this.copilotByokWireApi,
            copilot_byok_api_key: this.copilotByokApiKey,
            codex_api_key: this.codexApiKey,
            codex_auth_method: this.codexAuthMethod,
            codex_bedrock_region: this.codexBedrockRegion,
            codex_ollama_base_url: this.codexOllamaBaseUrl,
            inherit_github_env: this.inheritGithubEnv,
            app_session_key: window.APP_SESSION_KEY,
          };
        } else {
          // RunRequest schema — use the DW feature builders
          payload = {
            provider: this.aiProvider,
            feature: this.aiTaskType,  // maps to dw_generate_transform_from_input, etc.
            params: {
              prompt: query,
              inputs: this.inputs,
              transform_script: transformVal,
              expected_output: outputVal,
              output_format: this.outputFormat,
              agent_auto_recover: (this.aiTaskType === 'dw_generate_transform_from_expected' && this.agentAutoRecover) ? 'true' : 'false',
            },
            model: this.selectedModel,
            reasoning_effort: this.selectedReasoningEffort || '',
            enabled_skills: this.enabledSkills || [],
            claude_auth_method: this.claudeAuthMethod,
            claude_bedrock_region: this.claudeBedrockRegion,
            claude_vertex_project: this.claudeVertexProject,
            claude_vertex_region: this.claudeVertexRegion,
            claude_base_url: this.claudeBaseUrl,
            copilot_byok_type: this.copilotByokType,
            copilot_byok_base_url: this.copilotByokBaseUrl,
            copilot_byok_wire_api: this.copilotByokWireApi,
            copilot_byok_api_key: this.copilotByokApiKey,
            codex_api_key: this.codexApiKey,
            codex_auth_method: this.codexAuthMethod,
            codex_bedrock_region: this.codexBedrockRegion,
            codex_ollama_base_url: this.codexOllamaBaseUrl,
            inherit_github_env: this.inheritGithubEnv,
            app_session_key: window.APP_SESSION_KEY,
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
             if (!this.aiError) {
               this.thinkingSteps.push({ content: `✅ Generation complete!`, role: 'system' });
             }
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
      if (!text) return '';
      
      // Use Marked.js lexer for bulletproof code block extraction
      if (typeof marked !== 'undefined') {
        try {
          const tokens = marked.lexer(text);
          let genericFallback = null;
          let specificMatch = null;
          
          const isTargetLang = (lang) => {
            if (!lang) return false;
            const l = lang.toLowerCase().trim();
            if (language === 'dataweave') return l === 'dataweave' || l === 'dw';
            return l === language.toLowerCase();
          };

          for (const token of tokens) {
            if (token.type === 'code') {
              genericFallback = token.text; 
              if (isTargetLang(token.lang)) {
                specificMatch = token.text; 
              }
            }
          }
          
          if (specificMatch) return specificMatch.trim();
          if (genericFallback) return genericFallback.trim();
        } catch (e) {
          console.warn("Markdown parsing failed", e);
        }
      }

      // No regex fallback. If no code block found, or marked is missing, return raw text.
      return text.trim();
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

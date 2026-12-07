    import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

    const STORAGE_KEYS = {
      LAST_USER: 'frc2718_last_user_v3',
      SLACK_CFG: 'frc2718_slack_cfg_v3',
      SUPABASE_CFG: 'frc2718_supabase_cfg_v1',
      TOLERANCE_DEFAULTS: 'frc2718_tolerance_defaults_v1'
    };

    const DEFAULT_TOLERANCE_DEFAULTS = {
      'Hand tools': 0.0625,
      CNC: 0.005,
      'Laser cut': 0.005,
      Lathe: 0.005,
      '3D print': 0.005,
      Other: 0.0625
    };

    // App State
    let parts = [];
    let selectedProcess = '3D print';
    let selectedPriority = 'Normal';
    let activeProcessFilter = 'All';
    let hideDone = false;

    // Supabase Sync State
    let supabase = null;
    let backendReady = false;

    // Active Modal Target IDs
    let activeModalPartId = null;

    // Slack Config State
    let slackSettings = {
      webhookUrl: '',
      onNew: true,
      onDone: true,
      onCadFix: true
    };
    let toleranceDefaults = { ...DEFAULT_TOLERANCE_DEFAULTS };

    // Bootstrap
    window.addEventListener('DOMContentLoaded', async () => {
      loadSlackSettings();
      loadToleranceDefaults();
      updateToleranceInput();

      const lastUser = localStorage.getItem(STORAGE_KEYS.LAST_USER);
      if (lastUser) {
        document.getElementById('requesterInput').value = lastUser;
      }

      await initStorageBackend();
    });

    function loadSlackSettings() {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.SLACK_CFG) || 'null');
        if (saved) {
          slackSettings = { ...slackSettings, ...saved };
        }
      } catch {
        // ignore parse errors
      }
      updateSlackBadge();
    }

    function loadToleranceDefaults() {
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.TOLERANCE_DEFAULTS) || 'null');
        if (saved && typeof saved === 'object') {
          for (const process of Object.keys(DEFAULT_TOLERANCE_DEFAULTS)) {
            const value = Number(saved[process]);
            if (Number.isFinite(value) && value > 0) toleranceDefaults[process] = value;
          }
        }
      } catch {
        // Keep the built-in defaults when saved settings are invalid.
      }
    }

    function updateToleranceInput() {
      const input = document.getElementById('toleranceInput');
      if (input) input.value = toleranceDefaults[selectedProcess];
    }

    function updateSlackBadge() {
      const pill = document.getElementById('slackActivePill');
      if (slackSettings.webhookUrl && slackSettings.webhookUrl.startsWith('http')) {
        pill.classList.remove('hidden');
        pill.textContent = 'Slack Connected';
      } else {
        pill.classList.add('hidden');
      }
    }

    async function initStorageBackend() {
      let config;
      try {
        config = JSON.parse(localStorage.getItem(STORAGE_KEYS.SUPABASE_CFG) || 'null');
      } catch (err) {
        console.error('Invalid saved Supabase configuration:', err);
        setSyncStatusUI('error', 'Saved Supabase settings could not be read. Re-enter the project URL and public key.');
        return;
      }

      if (!config?.url || !config?.anonKey) {
        setSyncStatusUI('unconfigured');
        renderAll();
        return;
      }

      try {
        const projectUrl = new URL(config.url);
        if (!['https:', 'http:'].includes(projectUrl.protocol)) {
          throw new Error('Supabase URL must use HTTP or HTTPS.');
        }

        setSyncStatusUI('connecting');
        supabase = createClient(config.url, config.anonKey);
        await reloadPartsFromSupabase();
        backendReady = true;
        setSyncStatusUI('connected');
        renderAll();
        subscribeToParts();
      } catch (err) {
        backendReady = false;
        console.error('Supabase connection failed:', err);
        setSyncStatusUI('error', 'Supabase is unreachable or access was denied. Check the URL, public key, schema, and RLS policies.');
        renderAll();
      }
    }

    async function reloadPartsFromSupabase() {
      const { data, error } = await supabase
        .from('parts')
        .select('id, part_data')
        .order('created_at', { ascending: true });
      if (error) throw error;
      parts = data.map((row) => ({ ...row.part_data, id: row.id }));
      sortParts();
    }

    async function insertParts(newParts) {
      if (!backendReady || !supabase) throw new Error('Supabase is not connected.');
      const rows = newParts.map(({ id, ...partData }) => ({ part_data: partData }));
      const { data, error } = await supabase.from('parts').insert(rows).select('id, part_data');
      if (error) throw error;
      parts.push(...data.map((row) => ({ ...row.part_data, id: row.id })));
      sortParts();
      renderAll();
    }

    async function deleteParts(ids) {
      if (!backendReady || !supabase) throw new Error('Supabase is not connected.');
      const { data, error } = await supabase.from('parts').delete().in('id', ids).select('id');
      if (error) throw error;
      if (data.length !== ids.length) {
        throw new Error('Supabase did not delete all requested part rows.');
      }
    }

    function subscribeToParts() {
      supabase
        .channel('parts-queue-changes')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'parts' }, () => {
          reloadPartsFromSupabase()
            .then(renderAll)
            .catch((err) => {
              console.error('Supabase live refresh failed:', err);
              showToast('Could not refresh shared parts. Check your connection.');
            });
        })
        .subscribe((status) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            console.error('Supabase realtime subscription status:', status);
            setSyncStatusUI('error', 'Connected, but live updates are unavailable. Enable Realtime for public.parts in Supabase.');
          } else if (status === 'SUBSCRIBED') {
            setSyncStatusUI('connected');
          }
        });
    }

    function setSyncStatusUI(status, message = '') {
      const dot = document.getElementById('syncDot');
      const text = document.getElementById('syncText');
      const summary = document.getElementById('supabaseStatusSummary');
      if (status === 'connected') {
        dot.className = 'w-2 h-2 rounded-full bg-emerald-400 animate-pulse';
        text.textContent = 'Supabase Connected';
        summary.textContent = 'Connected to Supabase. Parts are shared across browsers and devices.';
        summary.className = 'text-xs text-emerald-400 leading-relaxed';
      } else if (status === 'connecting') {
        dot.className = 'w-2 h-2 rounded-full bg-amber-400 animate-pulse';
        text.textContent = 'Connecting to Supabase';
        summary.textContent = 'Connecting to the shared parts queue...';
        summary.className = 'text-xs text-amber-300 leading-relaxed';
      } else if (status === 'unconfigured') {
        dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
        text.textContent = 'Supabase Setup Needed';
        summary.textContent = 'Configure your Supabase project URL and public anon/publishable key to enable the shared queue. No parts are stored locally.';
        summary.className = 'text-xs text-amber-300 leading-relaxed';
      } else {
        dot.className = 'w-2 h-2 rounded-full bg-rose-400';
        text.textContent = 'Supabase Error';
        summary.textContent = message;
        summary.className = 'text-xs text-rose-300 leading-relaxed';
      }
    }

    function sortParts() {
      const prioRank = { 'Comp Critical': 0, 'Proto ASAP': 1, 'Normal': 2 };
      parts.sort((a, b) => {
        const impactDiff = (Number(b.blockedCount) || 0) - (Number(a.blockedCount) || 0);
        if (impactDiff !== 0) return impactDiff;
        const pDiff = (prioRank[a.priority] ?? 2) - (prioRank[b.priority] ?? 2);
        if (pDiff !== 0) return pDiff;
        return (b.createdAt || 0) - (a.createdAt || 0);
      });
    }

    function priorityLabel(priority) {
      if (priority === 'Proto ASAP') return 'ASAP';
      if (priority === 'Comp Critical') return 'Urgent/Critical';
      return priority || 'Normal';
    }

    // Slack Notification Helper
    async function sendSlackNotification(eventType, text) {
      if (!slackSettings.webhookUrl || !slackSettings.webhookUrl.startsWith('http')) return;
      if (eventType === 'new' && !slackSettings.onNew) return;
      if (eventType === 'done' && !slackSettings.onDone) return;
      if (eventType === 'cadfix' && !slackSettings.onCadFix) return;

      try {
        await fetch(slackSettings.webhookUrl, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text })
        });
      } catch (err) {
        console.error('Slack webhook error:', err);
      }
    }

    window.sendSlackTestPing = async function () {
      const urlInput = document.getElementById('slackWebhookInput').value.trim();
      if (!urlInput || !urlInput.startsWith('http')) {
        showToast('Enter a valid Slack Webhook URL first.');
        return;
      }
      try {
        await fetch(urlInput, {
          method: 'POST',
          mode: 'no-cors',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: '🤖 *2718 Parts Queue:* Test connection successful! Shop notifications are live.'
          })
        });
        showToast('Test ping sent to Slack!');
      } catch {
        showToast('Could not send ping—check URL.');
      }
    };

    // Form Controls
    window.selectProcess = function (proc) {
      selectedProcess = proc;
      updateToleranceInput();
      document.querySelectorAll('.process-btn').forEach((btn) => {
        const active = btn.dataset.process === proc;
        btn.className = active
          ? 'process-btn py-2 px-2.5 rounded-xl text-xs font-bold border transition text-center bg-emerald-500 text-[#0c0f12] border-emerald-500'
          : 'process-btn py-2 px-2.5 rounded-xl text-xs font-bold border transition text-center bg-[#111417] text-gray-300 border-[#2a3139] hover:border-gray-500';
      });
    };

    window.selectPriority = function (prio) {
      selectedPriority = prio;
      document.querySelectorAll('.priority-btn').forEach((btn) => {
        const active = btn.dataset.priority === prio;
        let activeStyle = 'bg-[#22282f] text-white border-emerald-500';
        if (prio === 'Proto ASAP') activeStyle = 'bg-amber-500/20 text-amber-300 border-amber-400';
        if (prio === 'Comp Critical') activeStyle = 'bg-rose-500/20 text-rose-300 border-rose-400';

        btn.className = active
          ? `priority-btn py-1.5 px-2 rounded-xl text-xs font-semibold border transition ${activeStyle}`
          : 'priority-btn py-1.5 px-2 rounded-xl text-xs font-semibold border transition bg-[#111417] text-gray-400 border-[#2a3139] hover:border-gray-500';
      });
    };

    window.handleMaterialPresetChange = function () {
      const val = document.getElementById('materialPreset').value;
      const customEl = document.getElementById('customMaterialInput');
      if (val === 'Custom') {
        customEl.classList.remove('hidden');
        customEl.focus();
      } else {
        customEl.classList.add('hidden');
      }
    };

    window.stepNumber = function (id, delta, minVal) {
      const el = document.getElementById(id);
      const cur = parseInt(el.value, 10) || minVal;
      el.value = Math.max(minVal, cur + delta);
    };

    window.resetForm = function () {
      document.getElementById('partNameInput').value = '';
      document.getElementById('revisionInput').value = 'v1';
      document.getElementById('qtyInput').value = '1';
      document.getElementById('spareInput').value = '0';
      document.getElementById('blockedCountInput').value = '0';
      updateToleranceInput();
      document.getElementById('cadLinkInput').value = '';
      document.getElementById('softDeadlineInput').value = '';
      document.getElementById('hardDeadlineInput').value = '';
      document.getElementById('notesInput').value = '';
      selectProcess('3D print');
      selectPriority('Normal');
    };

    // Submit New Part
    window.handleCreatePart = async function (e) {
      e.preventDefault();
      const requester = document.getElementById('requesterInput').value.trim();
      const partName = document.getElementById('partNameInput').value.trim();
      const revision = document.getElementById('revisionInput').value.trim() || 'v1';
      const subsystem = document.getElementById('subsystemSelect').value;
      const presetMat = document.getElementById('materialPreset').value;
      const customMat = document.getElementById('customMaterialInput').value.trim();
      const material = presetMat === 'Custom' ? (customMat || 'Custom Material') : presetMat;
      const qty = Math.max(1, parseInt(document.getElementById('qtyInput').value, 10) || 1);
      const spares = Math.max(0, parseInt(document.getElementById('spareInput').value, 10) || 0);
      const blockedCount = Math.max(0, parseInt(document.getElementById('blockedCountInput').value, 10) || 0);
      const tolerance = Number(document.getElementById('toleranceInput').value);
      const cadLink = document.getElementById('cadLinkInput').value.trim();
      const softDeadline = document.getElementById('softDeadlineInput').value;
      const hardDeadline = document.getElementById('hardDeadlineInput').value;
      const notes = document.getElementById('notesInput').value.trim();

      if (!backendReady || !supabase) {
        showToast('Connect Supabase before adding parts.');
        return;
      }

      if (!requester || !partName) {
        showToast('Requester name and part name are required.');
        return;
      }
      if (!Number.isFinite(tolerance) || tolerance <= 0) {
        showToast('Enter a tolerance greater than 0 inches.');
        return;
      }

      localStorage.setItem(STORAGE_KEYS.LAST_USER, requester);

      const newPart = {
        requester,
        partName,
        revision,
        subsystem,
        process: selectedProcess,
        material,
        qty,
        spares,
        blockedCount,
        tolerance,
        priority: selectedPriority,
        cadLink,
        softDeadline,
        hardDeadline,
        notes,
        status: 'todo',
        machinist: '',
        startedAt: null,
        pickupBin: '',
        cadFixReason: '',
        cadFixBy: '',
        postProcess: {
          deburred: false,
          tapped: false,
          testFitted: false
        },
        createdAt: Date.now()
      };

      try {
        await insertParts([newPart]);
      } catch (err) {
        console.error('Could not create part in Supabase:', err);
        showToast('Could not save this part to Supabase. Check access and try again.');
        return;
      }

      sendSlackNotification(
        'new',
        `🛠️ *New Part Request:* *${partName}* (\`${revision}\`) • ${subsystem}\n• *Process:* ${selectedProcess} | *Material:* ${material}\n• *Qty:* ${qty}${spares > 0 ? ` (+${spares} spares)` : ''} | *Priority:* ${priorityLabel(selectedPriority)}\n• *Requested by:* ${requester}${hardDeadline ? ` | *Hard Deadline:* ${hardDeadline}` : ''}`
      );

      showToast(`Queued ${partName} (${revision})`);
      resetForm();
    };

    // Column 1 -> Column 2: Claim & Start
    window.openClaimModal = function (id) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      activeModalPartId = id;
      document.getElementById('claimModalPartLabel').textContent = `${part.partName} (${part.revision}) • ${part.process}`;
      document.getElementById('claimMachinistInput').value = part.machinist || localStorage.getItem(STORAGE_KEYS.LAST_USER) || '';
      openModal('claimModal');
      setTimeout(() => document.getElementById('claimMachinistInput').focus(), 50);
    };

    window.confirmClaimPart = async function () {
      const machinist = document.getElementById('claimMachinistInput').value.trim();
      if (!machinist) {
        showToast('Enter a machinist name to start.');
        return;
      }
      localStorage.setItem(STORAGE_KEYS.LAST_USER, machinist);
      const saved = await updatePartFields(activeModalPartId, {
        status: 'making',
        machinist,
        startedAt: Date.now(),
        cadFixReason: '',
        cadFixBy: ''
      });
      if (!saved) return;
      closeModal('claimModal');
      showToast(`Assigned to ${machinist} — Making`);
    };

    // Post-Processing Checkboxes in Making Column
    window.togglePostProcess = async function (id, key) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      const current = part.postProcess || { deburred: false, tapped: false, testFitted: false };
      const updated = { ...current, [key]: !current[key] };
      await updatePartFields(id, { postProcess: updated });
    };

    // Column 2 -> Column 4: Mark Done + Pickup Bin
    window.openDoneModal = function (id) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      activeModalPartId = id;
      document.getElementById('doneModalPartLabel').textContent = `${part.partName} (${part.revision}) • Qty ${part.qty}${part.spares ? ` (+${part.spares})` : ''}`;
      document.getElementById('pickupBinInput').value = part.pickupBin || '';
      openModal('doneModal');
      setTimeout(() => document.getElementById('pickupBinInput').focus(), 50);
    };

    window.setBinPreset = function (binName) {
      document.getElementById('pickupBinInput').value = binName;
    };

    window.confirmMarkDone = async function () {
      const bin = document.getElementById('pickupBinInput').value.trim();
      if (!bin) {
        showToast('Please enter a Pickup Bin or drop-off location.');
        return;
      }
      const part = parts.find((p) => p.id === activeModalPartId);
      const saved = await updatePartFields(activeModalPartId, {
        status: 'done',
        pickupBin: bin,
        completedAt: Date.now()
      });
      if (!saved) return;
      closeModal('doneModal');

      if (part) {
        sendSlackNotification(
          'done',
          `✅ *Part Done:* *${part.partName}* (\`${part.revision}\`) for *${part.subsystem}* is ready!\n• *Pickup Location:* \`${bin}\`\n• *Qty:* ${part.qty}${part.spares > 0 ? ` (+${part.spares} spares)` : ''} | *Made by:* ${part.machinist || 'Shop'}`
        );
      }
      showToast(`Marked Done → Pickup: ${bin}`);
    };

    // Any Column -> Column 3: Needs CAD Fix
    window.openCadFixModal = function (id) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      activeModalPartId = id;
      document.getElementById('cadFixPartLabel').textContent = `${part.partName} (${part.revision}) • Requested by ${part.requester}`;
      document.getElementById('cadFixFlaggedByInput').value = part.machinist || localStorage.getItem(STORAGE_KEYS.LAST_USER) || '';
      document.getElementById('cadFixReasonInput').value = part.cadFixReason || '';
      openModal('cadFixModal');
      setTimeout(() => document.getElementById('cadFixReasonInput').focus(), 50);
    };

    window.confirmCadFix = async function () {
      const flaggedBy = document.getElementById('cadFixFlaggedByInput').value.trim() || 'Shop';
      const reason = document.getElementById('cadFixReasonInput').value.trim();
      if (!reason) {
        showToast('Please enter a reason so CAD knows what to fix.');
        return;
      }
      const part = parts.find((p) => p.id === activeModalPartId);
      const saved = await updatePartFields(activeModalPartId, {
        status: 'cadfix',
        cadFixReason: reason,
        cadFixBy: flaggedBy
      });
      if (!saved) return;
      closeModal('cadFixModal');

      if (part) {
        sendSlackNotification(
          'cadfix',
          `⚠️ *Needs CAD Fix:* *${part.partName}* (\`${part.revision}\`) flagged by *${flaggedBy}*\n• *Reason:* "${reason}"\n• *Requester:* ${part.requester}`
        );
      }
      showToast('Moved to Needs CAD Fix');
    };

    // Bump Revision / CAD Fixed -> Re-queue to 'To make'
    window.openRevisionModal = function (id, isFromCadFix = false) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      activeModalPartId = id;
      const nextRev = incrementVersion(part.revision);

      document.getElementById('revModalTitle').textContent = isFromCadFix
        ? 'CAD Fixed — Bump Rev & Re-queue'
        : 'Bump Part Revision';
      document.getElementById('revModalSubtitle').textContent = `Current: ${part.partName} (${part.revision}) → Next: ${nextRev}`;
      document.getElementById('newRevInput').value = nextRev;
      document.getElementById('newRevLinkInput').value = part.cadLink || '';
      document.getElementById('newRevNotesInput').value = '';
      openModal('revisionModal');
    };

    function incrementVersion(ver) {
      const match = String(ver).match(/^(.*?)(\d+)$/);
      if (match) {
        return `${match[1]}${parseInt(match[2], 10) + 1}`;
      }
      return `${ver}.1`;
    }

    window.confirmBumpRevision = async function () {
      const part = parts.find((p) => p.id === activeModalPartId);
      if (!part) return;

      const newRev = document.getElementById('newRevInput').value.trim() || incrementVersion(part.revision);
      const newLink = document.getElementById('newRevLinkInput').value.trim();
      const changeNote = document.getElementById('newRevNotesInput').value.trim();
      const mergedNotes = changeNote
        ? `[${newRev}: ${changeNote}] ${part.notes || ''}`.trim()
        : part.notes;

      const saved = await updatePartFields(part.id, {
        revision: newRev,
        cadLink: newLink,
        notes: mergedNotes,
        status: 'todo',
        machinist: '',
        startedAt: null,
        pickupBin: '',
        cadFixReason: '',
        cadFixBy: '',
        postProcess: { deburred: false, tapped: false, testFitted: false },
        createdAt: Date.now()
      });
      if (!saved) return;

      closeModal('revisionModal');
      showToast(`Re-queued ${part.partName} as ${newRev}`);
    };

    // Move Back / Re-open
    window.movePartDirect = async function (id, newStatus) {
      const saved = await updatePartFields(id, { status: newStatus });
      if (!saved) return;
      showToast(`Moved part to ${newStatus === 'todo' ? 'To make' : newStatus}`);
    };

    // Delete & Archive
    window.openDeleteModal = function (id) {
      const part = parts.find((p) => p.id === id);
      if (!part) return;
      activeModalPartId = id;
      document.getElementById('deleteModalText').textContent = `Remove "${part.partName} (${part.revision})" permanently from the queue?`;
      openModal('deleteModal');
    };

    window.confirmDeletePart = async function () {
      if (!activeModalPartId) return;
      try {
        await deleteParts([activeModalPartId]);
        parts = parts.filter((part) => part.id !== activeModalPartId);
        renderAll();
      } catch (err) {
        console.error('Could not delete part from Supabase:', err);
        showToast('Could not delete this part. Check access and try again.');
        return;
      }
      closeModal('deleteModal');
      showToast('Part deleted');
    };

    window.clearCompletedParts = async function () {
      const doneItems = parts.filter((p) => p.status === 'done');
      if (doneItems.length === 0) {
        showToast('No completed parts to archive.');
        return;
      }
      try {
        await deleteParts(doneItems.map((item) => item.id));
        parts = parts.filter((p) => p.status !== 'done');
        renderAll();
      } catch (err) {
        console.error('Could not archive completed parts in Supabase:', err);
        showToast('Could not archive completed parts. Check access and try again.');
        return;
      }
      showToast(`Cleared ${doneItems.length} finished part(s)`);
    };

    async function updatePartFields(id, updates) {
      if (!backendReady || !supabase) {
        showToast('Connect Supabase before updating parts.');
        return false;
      }
      const idx = parts.findIndex((part) => part.id === id);
      if (idx === -1) return false;

      const updatedPart = { ...parts[idx], ...updates };
      const partData = { ...updatedPart };
      delete partData.id;
      const { error } = await supabase.from('parts').update({ part_data: partData }).eq('id', id).select('id').single();
      if (error) {
        console.error('Could not update part in Supabase:', error);
        showToast('Could not save this update. Check access and try again.');
        return false;
      }

      parts[idx] = updatedPart;
      sortParts();
      renderAll();
      return true;
    }

    window.updateBlockedCount = async function (id, input) {
      const blockedCount = Number(input.value);
      if (!Number.isInteger(blockedCount) || blockedCount < 0 || blockedCount > 999) {
        showToast('Enter a whole number from 0 to 999 for things unblocked.');
        input.value = parts.find((part) => part.id === id)?.blockedCount ?? 0;
        return;
      }
      const saved = await updatePartFields(id, { blockedCount });
      if (!saved) input.value = parts.find((part) => part.id === id)?.blockedCount ?? 0;
    };

    // Config Modal Handlers
    window.openConfigModal = function (focusTab) {
      document.getElementById('slackWebhookInput').value = slackSettings.webhookUrl || '';
      document.getElementById('slackOnNew').checked = slackSettings.onNew !== false;
      document.getElementById('slackOnDone').checked = slackSettings.onDone !== false;
      document.getElementById('slackOnCadFix').checked = slackSettings.onCadFix !== false;
      let config = {};
      try {
        config = JSON.parse(localStorage.getItem(STORAGE_KEYS.SUPABASE_CFG) || '{}');
      } catch {
        config = {};
      }
      document.getElementById('supabaseUrlInput').value = config.url || '';
      document.getElementById('supabaseAnonKeyInput').value = config.anonKey || '';
      for (const [process, value] of Object.entries(toleranceDefaults)) {
        document.getElementById(`toleranceDefault${process.replace(/[^a-z0-9]/gi, '')}`).value = value;
      }
      openModal('configModal');
      if (focusTab === 'slack') {
        setTimeout(() => document.getElementById('slackWebhookInput').focus(), 50);
      }
    };

    window.saveConfigSettings = function () {
      const nextToleranceDefaults = {};
      for (const process of Object.keys(DEFAULT_TOLERANCE_DEFAULTS)) {
        const inputId = `toleranceDefault${process.replace(/[^a-z0-9]/gi, '')}`;
        const value = Number(document.getElementById(inputId).value);
        if (!Number.isFinite(value) || value <= 0) {
          showToast(`Enter a valid ${process} default tolerance greater than 0.`);
          return;
        }
        nextToleranceDefaults[process] = value;
      }

      const supabaseUrl = document.getElementById('supabaseUrlInput').value.trim();
      const supabaseAnonKey = document.getElementById('supabaseAnonKeyInput').value.trim();
      if (Boolean(supabaseUrl) !== Boolean(supabaseAnonKey)) {
        showToast('Enter both the Supabase project URL and public anon/publishable key.');
        return;
      }
      if (supabaseUrl) {
        try {
          const parsedUrl = new URL(supabaseUrl);
          if (!['https:', 'http:'].includes(parsedUrl.protocol)) throw new Error('Unsupported protocol');
          if (/service_role|sb_secret_/i.test(supabaseAnonKey)) throw new Error('Secret key not allowed');
        } catch {
          showToast('Use a valid Supabase URL and the public anon/publishable key, never a service-role key.');
          return;
        }
      }

      const previousSupabaseConfig = localStorage.getItem(STORAGE_KEYS.SUPABASE_CFG) || '';
      const nextSupabaseConfig = supabaseUrl ? JSON.stringify({ url: supabaseUrl, anonKey: supabaseAnonKey }) : '';
      const supabaseConfigChanged = previousSupabaseConfig !== nextSupabaseConfig;

      slackSettings = {
        webhookUrl: document.getElementById('slackWebhookInput').value.trim(),
        onNew: document.getElementById('slackOnNew').checked,
        onDone: document.getElementById('slackOnDone').checked,
        onCadFix: document.getElementById('slackOnCadFix').checked
      };
      localStorage.setItem(STORAGE_KEYS.SLACK_CFG, JSON.stringify(slackSettings));
      updateSlackBadge();
      const currentTolerance = Number(document.getElementById('toleranceInput').value);
      const previousDefault = toleranceDefaults[selectedProcess];
      toleranceDefaults = nextToleranceDefaults;
      localStorage.setItem(STORAGE_KEYS.TOLERANCE_DEFAULTS, JSON.stringify(toleranceDefaults));
      if (currentTolerance === previousDefault) updateToleranceInput();

      if (nextSupabaseConfig) {
        localStorage.setItem(STORAGE_KEYS.SUPABASE_CFG, nextSupabaseConfig);
      } else {
        localStorage.removeItem(STORAGE_KEYS.SUPABASE_CFG);
      }

      if (supabaseConfigChanged) {
        closeModal('configModal');
        location.reload();
        return;
      }
      closeModal('configModal');
      showToast('Shop settings saved');
    };

    window.clearSavedConfig = function () {
      localStorage.removeItem(STORAGE_KEYS.SLACK_CFG);
      localStorage.removeItem(STORAGE_KEYS.SUPABASE_CFG);
      localStorage.removeItem(STORAGE_KEYS.TOLERANCE_DEFAULTS);
      slackSettings = { webhookUrl: '', onNew: true, onDone: true, onCadFix: true };
      const currentTolerance = Number(document.getElementById('toleranceInput').value);
      const previousDefault = toleranceDefaults[selectedProcess];
      toleranceDefaults = { ...DEFAULT_TOLERANCE_DEFAULTS };
      if (currentTolerance === previousDefault) updateToleranceInput();
      updateSlackBadge();
      location.reload();
    };

    // Filtering & Display Toggles
    window.setProcessFilter = function (proc) {
      activeProcessFilter = proc;
      renderAll();
    };

    window.clearAdvancedFilters = function () {
      document.getElementById('subsystemFilter').value = 'All';
      document.getElementById('priorityFilter').value = 'All';
      document.getElementById('stageFilter').value = 'All';
      document.getElementById('deadlineFilter').value = 'All';
      document.getElementById('searchInput').value = '';
      activeProcessFilter = 'All';
      renderAll();
    };

    window.toggleHideDone = function () {
      hideDone = !hideDone;
      const btn = document.getElementById('hideDoneBtn');
      const dot = document.getElementById('hideDoneDot');
      const doneCol = document.getElementById('doneColumnWrapper');
      const grid = document.getElementById('kanbanGrid');

      if (hideDone) {
        btn.className = 'px-3.5 py-2 rounded-xl text-xs font-bold border border-emerald-500 bg-emerald-500/15 text-emerald-300 transition whitespace-nowrap flex items-center gap-1.5';
        dot.className = 'w-2 h-2 rounded-full bg-emerald-400';
        doneCol.classList.add('hidden');
        grid.className = 'grid grid-cols-1 md:grid-cols-3 gap-4 items-start';
      } else {
        btn.className = 'px-3.5 py-2 rounded-xl text-xs font-semibold border border-[#2a3139] bg-[#111417] text-gray-300 hover:border-emerald-400/50 transition whitespace-nowrap flex items-center gap-1.5';
        dot.className = 'w-2 h-2 rounded-full bg-gray-500';
        doneCol.classList.remove('hidden');
        grid.className = 'grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-4 gap-4 items-start';
      }
    };

    // Deadline & Elapsed Helpers
    function getDeadlineInfo(part) {
      const today = new Date();
      const todayStr = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, '0'),
        String(today.getDate()).padStart(2, '0'),
      ].join('-');
      const isPastHard = Boolean(part.hardDeadline && part.hardDeadline < todayStr && part.status !== 'done');
      const isDueToday = Boolean(part.hardDeadline && part.hardDeadline === todayStr && part.status !== 'done');
      return { isPastHard, isDueToday };
    }

    function formatElapsed(ts) {
      if (!ts) return 'Just started';
      const mins = Math.max(1, Math.floor((Date.now() - ts) / 60000));
      if (mins < 60) return `${mins}m active`;
      const hrs = Math.floor(mins / 60);
      if (hrs < 24) return `${hrs}h ${mins % 60}m active`;
      return `${Math.floor(hrs / 24)}d active`;
    }

    function formatDateShort(iso) {
      if (!iso) return '';
      const [, m, d] = iso.split('-');
      return `${parseInt(m, 10)}/${parseInt(d, 10)}`;
    }

    // Render Pipeline
    window.renderAll = function () {
      renderKPIs();
      renderFilterPills();
      renderBoard();
    };

    function renderKPIs() {
      document.getElementById('kpiToMake').textContent = parts.filter((p) => p.status === 'todo').length;
      document.getElementById('kpiMaking').textContent = parts.filter((p) => p.status === 'making').length;
      document.getElementById('kpiCadFix').textContent = parts.filter((p) => p.status === 'cadfix').length;
      document.getElementById('kpiOverdue').textContent = parts.filter((p) => getDeadlineInfo(p).isPastHard).length;
    }

    function renderFilterPills() {
      const tabs = ['All', '3D print', 'CNC', 'Laser cut', 'Lathe', 'Hand tools', 'Other'];
      const container = document.getElementById('filterTabs');

      container.innerHTML = tabs
        .map((tab) => {
          const count = tab === 'All' ? parts.length : parts.filter((p) => p.process === tab).length;
          const active = activeProcessFilter === tab;
          return `
            <button type="button" onclick="setProcessFilter('${tab}')"
              class="px-3 py-1.5 rounded-xl text-xs font-bold border transition flex items-center gap-2 ${
                active
                  ? 'bg-emerald-500 text-[#0c0f12] border-emerald-500'
                  : 'bg-[#111417] text-gray-300 border-[#2a3139] hover:border-gray-500'
              }">
              <span>${tab}</span>
              <span class="px-1.5 py-0.2 rounded text-[11px] font-mono ${
                active ? 'bg-[#0c0f12]/20 text-[#0c0f12]' : 'bg-[#22282f] text-gray-400'
              }">${count}</span>
            </button>
          `;
        })
        .join('');

      const subsystemFilter = document.getElementById('subsystemFilter');
      const selectedSubsystem = subsystemFilter.value || 'All';
      const standardSubsystems = ['Intake', 'Drivetrain', 'Shooter', 'Arm/Elevator', 'Electronics', 'Other'];
      const customSubsystems = [...new Set(parts.map((p) => p.subsystem).filter(Boolean))]
        .filter((subsystem) => !standardSubsystems.includes(subsystem))
        .sort((a, b) => a.localeCompare(b));
      const subsystems = [...standardSubsystems, ...customSubsystems];
      subsystemFilter.innerHTML = [
        '<option value="All">All subsystems</option>',
        ...subsystems.map((subsystem) =>
          `<option value="${escapeHTML(subsystem)}">${escapeHTML(subsystem)}</option>`
        ),
      ].join('');
      subsystemFilter.value = subsystems.includes(selectedSubsystem) ? selectedSubsystem : 'All';
    }

    window.renderBoard = function () {
      const query = document.getElementById('searchInput').value.toLowerCase().trim();
      const subsystemFilter = document.getElementById('subsystemFilter').value;
      const priorityFilter = document.getElementById('priorityFilter').value;
      const stageFilter = document.getElementById('stageFilter').value;
      const deadlineFilter = document.getElementById('deadlineFilter').value;
      const today = new Date();
      const todayStr = [
        today.getFullYear(),
        String(today.getMonth() + 1).padStart(2, '0'),
        String(today.getDate()).padStart(2, '0'),
      ].join('-');
      const nextWeek = new Date(today);
      nextWeek.setDate(nextWeek.getDate() + 7);
      const nextWeekStr = [
        nextWeek.getFullYear(),
        String(nextWeek.getMonth() + 1).padStart(2, '0'),
        String(nextWeek.getDate()).padStart(2, '0'),
      ].join('-');

      const filtered = parts.filter((p) => {
        if (activeProcessFilter !== 'All' && p.process !== activeProcessFilter) return false;
        if (subsystemFilter !== 'All' && p.subsystem !== subsystemFilter) return false;
        if (priorityFilter !== 'All' && p.priority !== priorityFilter) return false;
        if (stageFilter !== 'All' && p.status !== stageFilter) return false;
        if (deadlineFilter === 'Overdue' && !getDeadlineInfo(p).isPastHard) return false;
        if (deadlineFilter === 'Due today' && p.hardDeadline !== todayStr) return false;
        if (deadlineFilter === 'Next 7 days' &&
          (!p.hardDeadline || p.hardDeadline < todayStr || p.hardDeadline > nextWeekStr)) return false;
        if (deadlineFilter === 'No deadline' && p.hardDeadline) return false;
        if (query) {
          const blob = `${p.partName} ${p.requester} ${p.subsystem} ${p.material} ${p.notes} ${p.pickupBin || ''} ${p.machinist || ''} ${p.revision}`.toLowerCase();
          if (!blob.includes(query)) return false;
        }
        return true;
      });

      const todo = filtered.filter((p) => p.status === 'todo');
      const making = filtered.filter((p) => p.status === 'making');
      const cadfix = filtered.filter((p) => p.status === 'cadfix');
      const done = filtered.filter((p) => p.status === 'done');

      document.getElementById('colCountTodo').textContent = todo.length;
      document.getElementById('colCountMaking').textContent = making.length;
      document.getElementById('colCountCadFix').textContent = cadfix.length;
      document.getElementById('colCountDone').textContent = done.length;

      renderColumn('colTodo', todo, 'Queue is clear. Submit a part request on the left.');
      renderColumn('colMaking', making, 'No parts actively on machines.');
      renderColumn('colCadFix', cadfix, 'No parts waiting on CAD revisions.');
      renderColumn('colDone', done, 'Finished parts with pickup bins appear here.');
    };

    function renderColumn(elId, list, emptyText) {
      const container = document.getElementById(elId);
      if (list.length === 0) {
        container.innerHTML = `
          <div class="border border-dashed border-[#2a3139] rounded-xl p-6 text-center text-xs text-gray-500">
            ${emptyText}
          </div>
        `;
        return;
      }
      container.innerHTML = list.map((part) => buildCardHTML(part)).join('');
    }

    function buildCardHTML(part) {
      const { isPastHard, isDueToday } = getDeadlineInfo(part);
      const nextRev = incrementVersion(part.revision);

      // Priority Tag
      let priorityTag = '';
      if (part.priority === 'Comp Critical') {
        priorityTag = `<span class="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider bg-rose-500/20 text-rose-300 border border-rose-500/40">${priorityLabel(part.priority)}</span>`;
      } else if (part.priority === 'Proto ASAP') {
        priorityTag = `<span class="px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-500/40">${priorityLabel(part.priority)}</span>`;
      }

      // Deadline Pill
      let deadlinePill = '';
      if (isPastHard) {
        deadlinePill = `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/50">⚠ Hard: ${formatDateShort(part.hardDeadline)} OVERDUE</span>`;
      } else if (isDueToday) {
        deadlinePill = `<span class="px-2 py-0.5 rounded text-[11px] font-bold bg-rose-500/20 text-rose-300 border border-rose-500/40">🔥 Hard: Today</span>`;
      } else if (part.hardDeadline) {
        deadlinePill = `<span class="px-2 py-0.5 rounded text-[11px] bg-[#111417] text-gray-300 border border-[#2a3139]">Hard: ${formatDateShort(part.hardDeadline)}</span>`;
      } else if (part.softDeadline) {
        deadlinePill = `<span class="px-2 py-0.5 rounded text-[11px] bg-[#111417] text-gray-400 border border-[#2a3139]">Soft: ${formatDateShort(part.softDeadline)}</span>`;
      }

      // CAD Link
      const cadLinkHTML = part.cadLink
        ? `<a href="${escapeHTML(part.cadLink)}" target="_blank" rel="noopener noreferrer"
             class="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 hover:underline">
             <span>Onshape</span>
             <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14"/></svg>
           </a>`
        : '';

      // Status-Specific Middle Sections
      let middleStatusBlock = '';

      if (part.status === 'making') {
        const pp = part.postProcess || { deburred: false, tapped: false, testFitted: false };
        middleStatusBlock = `
          <div class="mt-2.5 pt-2.5 border-t border-[#2a3139] space-y-2">
            <div class="flex items-center justify-between text-[11px]">
              <span class="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                👷 ${escapeHTML(part.machinist || 'Assigned')}
              </span>
              <span class="text-gray-400 font-mono">${formatElapsed(part.startedAt)}</span>
            </div>

            <!-- Post-Processing Checkboxes -->
            <div class="bg-[#111417] border border-[#2a3139] rounded-xl p-2">
              <div class="text-[10px] uppercase tracking-wider text-gray-500 font-semibold mb-1.5">Post-Processing</div>
              <div class="flex flex-wrap gap-2.5 text-xs text-gray-300">
                <label class="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" ${pp.deburred ? 'checked' : ''} onchange="togglePostProcess('${part.id}', 'deburred')" class="accent-emerald-500 rounded" />
                  <span>Deburred</span>
                </label>
                <label class="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" ${pp.tapped ? 'checked' : ''} onchange="togglePostProcess('${part.id}', 'tapped')" class="accent-emerald-500 rounded" />
                  <span>Tapped/Drilled</span>
                </label>
                <label class="inline-flex items-center gap-1.5 cursor-pointer">
                  <input type="checkbox" ${pp.testFitted ? 'checked' : ''} onchange="togglePostProcess('${part.id}', 'testFitted')" class="accent-emerald-500 rounded" />
                  <span>Test-Fitted</span>
                </label>
              </div>
            </div>
          </div>
        `;
      } else if (part.status === 'cadfix') {
        middleStatusBlock = `
          <div class="mt-2.5 bg-amber-500/10 border border-amber-500/40 rounded-xl p-2.5 space-y-1">
            <div class="text-[11px] font-bold text-amber-300 flex items-center justify-between">
              <span>⚠ Flagged by ${escapeHTML(part.cadFixBy || 'Shop')}</span>
            </div>
            <p class="text-xs text-amber-100 leading-snug">${escapeHTML(part.cadFixReason || 'Revision requested')}</p>
          </div>
        `;
      } else if (part.status === 'done') {
        const pp = part.postProcess || {};
        const doneChecks = [
          pp.deburred ? 'Deburred' : null,
          pp.tapped ? 'Tapped/Drilled' : null,
          pp.testFitted ? 'Test-Fitted' : null
        ].filter(Boolean);

        middleStatusBlock = `
          <div class="mt-2.5 pt-2.5 border-t border-[#2a3139] space-y-1.5">
            <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 text-xs font-bold">
              <span>📦 Pickup: ${escapeHTML(part.pickupBin || 'Shop Bench')}</span>
            </div>
            ${
              doneChecks.length > 0
                ? `<div class="text-[11px] text-gray-400">✓ ${doneChecks.join(' • ')}</div>`
                : ''
            }
          </div>
        `;
      }

      // Action Buttons Footer per Column
      let actionFooter = '';
      if (part.status === 'todo') {
        actionFooter = `
          <button type="button" onclick="openClaimModal('${part.id}')"
            class="flex-1 py-1.5 px-2.5 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-[#0c0f12] transition">
            Claim &amp; Start
          </button>
          <button type="button" onclick="openCadFixModal('${part.id}')" title="Flag for CAD Fix"
            class="py-1.5 px-2.5 rounded-xl text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 transition">
            CAD Fix
          </button>
        `;
      } else if (part.status === 'making') {
        actionFooter = `
          <button type="button" onclick="movePartDirect('${part.id}', 'todo')" title="Return to To make"
            class="py-1.5 px-2 rounded-xl text-xs font-semibold bg-[#111417] hover:bg-[#22282f] text-gray-400 border border-[#2a3139] transition">
            ←
          </button>
          <button type="button" onclick="openDoneModal('${part.id}')"
            class="flex-1 py-1.5 px-2.5 rounded-xl text-xs font-bold bg-emerald-500 hover:bg-emerald-400 text-[#0c0f12] transition">
            Mark Done
          </button>
          <button type="button" onclick="openCadFixModal('${part.id}')" title="Flag for CAD Fix"
            class="py-1.5 px-2.5 rounded-xl text-xs font-semibold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 transition">
            CAD Fix
          </button>
        `;
      } else if (part.status === 'cadfix') {
        actionFooter = `
          <button type="button" onclick="openRevisionModal('${part.id}', true)"
            class="w-full py-2 px-3 rounded-xl text-xs font-extrabold bg-emerald-500 hover:bg-emerald-400 text-[#0c0f12] transition">
            CAD Fixed (Bump ${escapeHTML(part.revision)} → ${escapeHTML(nextRev)} &amp; Re-queue)
          </button>
        `;
      } else if (part.status === 'done') {
        actionFooter = `
          <button type="button" onclick="movePartDirect('${part.id}', 'making')"
            class="flex-1 py-1.5 px-2.5 rounded-xl text-xs font-semibold bg-[#111417] hover:bg-[#22282f] text-gray-300 border border-[#2a3139] transition">
            Re-open
          </button>
        `;
      }

      const cardBorderClass =
        part.status === 'cadfix'
          ? 'border-amber-500/60'
          : isPastHard
          ? 'border-rose-500/70 pulse-overdue'
          : 'border-[#2a3139] hover:border-gray-600';

      return `
        <article class="bg-[#1a1f24] border ${cardBorderClass} rounded-2xl p-3.5 shadow-md transition">
          <!-- Header Row -->
          <div class="flex items-start justify-between gap-2">
            <div>
              <div class="flex items-center flex-wrap gap-1.5">
                <h4 class="text-sm font-bold text-white leading-snug break-all">${escapeHTML(part.partName)}</h4>
                <span class="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-mono text-[11px] font-bold">
                  ${escapeHTML(part.revision)}
                </span>
              </div>
              <div class="text-[11px] text-gray-400 mt-0.5">
                <span class="text-gray-200 font-medium">${escapeHTML(part.subsystem)}</span> • by ${escapeHTML(part.requester)}
              </div>
            </div>

            <!-- Bump Rev & Delete Quick Buttons -->
            <div class="flex items-center gap-1 shrink-0">
              <button type="button" onclick="openRevisionModal('${part.id}', false)"
                title="Bump Rev (${escapeHTML(part.revision)} → ${escapeHTML(nextRev)})"
                class="px-1.5 py-1 rounded-lg text-[10px] font-mono font-bold bg-[#111417] hover:bg-[#22282f] text-gray-300 hover:text-emerald-300 border border-[#2a3139] transition">
                ${escapeHTML(part.revision)}→${escapeHTML(nextRev)}
              </button>
              <button type="button" onclick="openDeleteModal('${part.id}')" title="Delete part"
                class="p-1 rounded-lg text-gray-400 hover:text-rose-400 hover:bg-[#22282f] transition">
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16"/></svg>
              </button>
            </div>
          </div>

          <!-- Specs Badges -->
          <div class="mt-2.5 flex flex-wrap items-center gap-1.5">
            <span class="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-[#22282f] text-gray-200 border border-[#313944]">
              ${escapeHTML(part.process)}
            </span>
            <span class="px-2 py-0.5 rounded-md text-[11px] font-bold bg-[#111417] text-emerald-300 border border-[#2a3139]">
              Qty: ${part.qty}${part.spares > 0 ? ` (+${part.spares} spares)` : ''}
            </span>
            <label class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-500/10 text-amber-200 border border-amber-500/30">
              Unblocks
              <input aria-label="Things this part unblocks" type="number" min="0" max="999" step="1"
                value="${Number(part.blockedCount) || 0}" onchange="updateBlockedCount('${part.id}', this)"
                class="w-10 bg-transparent text-center text-amber-100 focus:outline-none" />
            </label>
            ${priorityTag}
          </div>

          <div class="mt-2 text-xs text-gray-300">
            Material: <span class="font-medium text-white">${escapeHTML(part.material)}</span>
            <span class="text-gray-500 mx-1">•</span>
            Tolerance: <span class="font-medium text-white">±${Number(part.tolerance ?? toleranceDefaults[part.process] ?? DEFAULT_TOLERANCE_DEFAULTS.Other)}&quot;</span>
          </div>

          <!-- Notes -->
          ${
            part.notes
              ? `<p class="mt-2 text-xs text-gray-400 bg-[#111417] border border-[#2a3139]/80 rounded-xl p-2 leading-relaxed">
                   ${escapeHTML(part.notes)}
                 </p>`
              : ''
          }

          <!-- Deadline & Onshape Link -->
          ${
            deadlinePill || cadLinkHTML
              ? `<div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                   <div>${deadlinePill}</div>
                   <div>${cadLinkHTML}</div>
                 </div>`
              : ''
          }

          <!-- Stage-Specific Status Block -->
          ${middleStatusBlock}

          <!-- Action Buttons Footer -->
          <div class="mt-3 pt-2.5 border-t border-[#2a3139] flex items-center gap-1.5">
            ${actionFooter}
          </div>
        </article>
      `;
    }

    // Export CSV
    window.exportCSV = function () {
      if (parts.length === 0) {
        showToast('No parts in queue to export.');
        return;
      }

      const headers = [
        'ID',
        'Part',
        'Rev',
        'Subsystem',
        'Process',
        'Material',
        'Qty',
        'Spares',
        'Things Unblocked',
        'Tolerance (± inches)',
        'Priority',
        'Status',
        'Machinist',
        'Pickup Bin',
        'CAD Fix Reason',
        'Requester',
        'Soft Deadline',
        'Hard Deadline',
        'Notes',
        'CAD Link'
      ];

      const rows = parts.map((p) => [
        p.id || '',
        p.partName || '',
        p.revision || '',
        p.subsystem || '',
        p.process || '',
        p.material || '',
        p.qty ?? 1,
        p.spares ?? 0,
        p.blockedCount ?? 0,
        p.tolerance ?? toleranceDefaults[p.process] ?? DEFAULT_TOLERANCE_DEFAULTS.Other,
        p.priority || '',
        p.status || '',
        p.machinist || '',
        p.pickupBin || '',
        (p.cadFixReason || '').replace(/"/g, '""'),
        p.requester || '',
        p.softDeadline || '',
        p.hardDeadline || '',
        (p.notes || '').replace(/"/g, '""'),
        p.cadLink || ''
      ]);

      const csvBody = [
        headers.join(','),
        ...rows.map((row) => row.map((cell) => `"${cell}"`).join(','))
      ].join('\n');

      const blob = new Blob([csvBody], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `2718_Parts_Queue_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showToast(`Exported ${parts.length} parts to CSV`);
    };

    // Load Sample FRC Parts across all 4 columns
    window.loadDemoParts = async function () {
      const today = new Date();
      const offsetDate = (days) => {
        const d = new Date(today);
        d.setDate(d.getDate() + days);
        return d.toISOString().split('T')[0];
      };

      const sampleParts = [
        {
          requester: 'Charles K.',
          partName: 'Intake_SidePlate_Left',
          revision: 'v2',
          subsystem: 'Intake',
          process: 'CNC',
          material: '1/4" 6061 Aluminum',
          qty: 2,
          spares: 1,
          blockedCount: 6,
          tolerance: 0.005,
          priority: 'Comp Critical',
          cadLink: 'https://cad.onshape.com',
          softDeadline: offsetDate(1),
          hardDeadline: offsetDate(2),
          notes: 'Press-fit 1.125" bearing pockets. Deburr all edges.',
          status: 'making',
          machinist: 'Gabe R.',
          startedAt: Date.now() - 45 * 60000,
          pickupBin: '',
          cadFixReason: '',
          cadFixBy: '',
          postProcess: { deburred: true, tapped: true, testFitted: false },
          createdAt: Date.now() - 7200000
        },
        {
          requester: 'Emma W.',
          partName: 'Flywheel_Hood_Deflector',
          revision: 'v1',
          subsystem: 'Shooter',
          process: '3D print',
          material: 'PLA+ / PETG',
          qty: 2,
          spares: 2,
          blockedCount: 2,
          tolerance: 0.005,
          priority: 'Proto ASAP',
          cadLink: 'https://cad.onshape.com',
          softDeadline: offsetDate(-2),
          hardDeadline: offsetDate(-1),
          notes: '4 walls, 40% gyroid infill, print on side.',
          status: 'todo',
          machinist: '',
          startedAt: null,
          pickupBin: '',
          cadFixReason: '',
          cadFixBy: '',
          postProcess: { deburred: false, tapped: false, testFitted: false },
          createdAt: Date.now() - 5400000
        },
        {
          requester: 'Truett B.',
          partName: 'Elevator_Carriage_Gusset',
          revision: 'v1',
          subsystem: 'Arm/Elevator',
          process: 'CNC',
          material: '1/8" 6061 Aluminum',
          qty: 4,
          spares: 1,
          blockedCount: 1,
          tolerance: 0.005,
          priority: 'Normal',
          cadLink: 'https://cad.onshape.com',
          softDeadline: offsetDate(2),
          hardDeadline: offsetDate(4),
          notes: '10-32 clearance holes on 1" pitch.',
          status: 'cadfix',
          machinist: '',
          startedAt: null,
          pickupBin: '',
          cadFixReason: 'Internal pocket corners have 0.03" radius—need dogbones for 1/8" endmill.',
          cadFixBy: 'Gabe R.',
          postProcess: { deburred: false, tapped: false, testFitted: false },
          createdAt: Date.now() - 3600000
        },
        {
          requester: 'Alex M.',
          partName: 'Bellypan_RIO_Mount',
          revision: 'v3',
          subsystem: 'Electronics',
          process: 'Laser cut',
          material: '1/4" Polycarbonate',
          qty: 1,
          spares: 0,
          blockedCount: 0,
          tolerance: 0.005,
          priority: 'Normal',
          cadLink: 'https://cad.onshape.com',
          softDeadline: offsetDate(0),
          hardDeadline: offsetDate(1),
          notes: 'Keep protective film on until wiring.',
          status: 'done',
          machinist: 'Alex M.',
          startedAt: Date.now() - 10800000,
          pickupBin: 'Bin A',
          cadFixReason: '',
          cadFixBy: '',
          postProcess: { deburred: true, tapped: false, testFitted: true },
          createdAt: Date.now() - 14400000
        }
      ];

      if (!backendReady) {
        showToast('Connect Supabase before adding demo parts.');
        return;
      }
      try {
        await insertParts(sampleParts);
      } catch (err) {
        console.error('Could not add demo parts to Supabase:', err);
        showToast('Could not add demo parts. Check access and try again.');
        return;
      }
      showToast('Added 4 demo parts across workflow columns');
    };

    // Modal & Utility Functions
    window.openModal = function (id) {
      document.getElementById(id).classList.remove('hidden');
    };

    window.closeModal = function (id) {
      document.getElementById(id).classList.add('hidden');
    };

    function showToast(message) {
      const toast = document.getElementById('toast');
      document.getElementById('toastMsg').textContent = message;
      toast.classList.remove('opacity-0', 'translate-y-2');
      clearTimeout(window._toastTimer);
      window._toastTimer = setTimeout(() => {
        toast.classList.add('opacity-0', 'translate-y-2');
      }, 2800);
    }

    function escapeHTML(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

export interface DialoguePanel {
    conversation: string;
    index: number;
    speaker: string;
    lines: string[];
    buttons: { label: string; action: 'choose' | 'finish' | 'cancel'; info?: number }[];
}

// Each string enters the document through textContent. The overlay has its own
// node so opening or closing a conversation preserves the gamemode's widgets.
export function dialoguePanelScript(panel?: DialoguePanel): string {
    return `(function(model) {
        const old = document.getElementById("skymp-private-player-dialogue");
        if (old) old.remove();
        if (!model) return;
        const dialog = document.createElement("dialog");
        dialog.id = "skymp-private-player-dialogue";
        dialog.style.cssText = "max-width:min(600px,76vw);width:90%;max-height:62vh;background:#171819f5;color:#f1efe7;border:1px solid #aaa69b;padding:22px 26px;font:18px/1.4 sans-serif;text-align:left";
        const title = document.createElement("strong");
        title.textContent = model.speaker;
        dialog.appendChild(title);
        for (const line of model.lines) {
            const text = document.createElement("p");
            text.textContent = line;
            dialog.appendChild(text);
        }
        let sent = false;
        function choose(action, info) {
            if (sent) return;
            sent = true;
            dialog.querySelectorAll("button").forEach(button => button.disabled = true);
            window.skyrimPlatform.sendMessage("boyhousePrivateDialogue", model.conversation, model.index, action, info || 0);
        }
        for (const option of model.buttons) {
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = option.label;
            button.style.cssText = "display:block;width:100%;text-align:left;margin-top:8px;padding:8px 12px;font:inherit;background:#292b2c;color:inherit;border:1px solid #79786f;cursor:pointer";
            button.onclick = () => choose(option.action, option.info);
            dialog.appendChild(button);
        }
        dialog.addEventListener("cancel", event => { event.preventDefault(); choose("cancel"); });
        document.body.appendChild(dialog);
        dialog.showModal();
    })(${JSON.stringify(panel ?? null)});`;
}

export function dialogueObservationScript(model?: { speaker: string; prompt: string; lines: string[] }): string {
    return `(function(model) {
        const old = document.getElementById("skymp-party-dialogue");
        if (old) old.remove();
        if (!model) return;
        const panel = document.createElement("aside");
        panel.id = "skymp-party-dialogue";
        panel.style.cssText = "position:fixed;right:3%;bottom:12%;max-width:34em;max-height:50vh;overflow:auto;background:#171819ee;color:#f1efe7;border-left:2px solid #aaa69b;padding:12px 18px;font:16px/1.4 sans-serif;pointer-events:none";
        const heading = document.createElement("strong");
        heading.textContent = model.speaker;
        panel.appendChild(heading);
        for (const line of [model.prompt, ...model.lines]) {
            const text = document.createElement("p");
            text.style.margin = "4px 0";
            text.textContent = line;
            panel.appendChild(text);
        }
        document.body.appendChild(panel);
    })(${JSON.stringify(model ?? null)});`;
}

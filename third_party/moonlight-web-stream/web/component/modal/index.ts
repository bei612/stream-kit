import { Component } from "../index"
import { showNotification } from "../notification"
import { getCurrentLanguage, getTranslations } from "../../i18n"
import { FormModal } from "./form"

export interface Modal<Output> extends Component {
    readonly label?: string
    onFinish(abort: AbortSignal): Promise<Output>
}

let modalAbort: AbortController | null = null
const modalBackground = document.getElementById("modal-overlay")
const modalParent = document.getElementById("modal-parent")

// Don't allow context menu event through this background
modalBackground?.addEventListener("contextmenu", event => {
    event.stopImmediatePropagation()
})

export function getModalBackground(): HTMLElement | null {
    return modalBackground
}

export async function showModal<Output>(modal: Modal<Output>): Promise<Output | null> {
    if (!modalParent || !(modalBackground instanceof HTMLDialogElement)) {
        const i = getTranslations(getCurrentLanguage()).common
        showNotification(modalParent ? i.missingModalOverlay : i.missingModalParent)
        return null
    }

    modalAbort?.abort()
    const owner = new AbortController()
    const dialog = modalBackground
    modalAbort = owner
    if (modal.label) dialog.setAttribute("aria-label", modal.label)
    else dialog.removeAttribute("aria-label")
    modal.mount(modalParent)
    owner.signal.addEventListener("abort", () => {
        dialog.close()
        modal.unmount(modalParent)
        modalAbort = null
    }, { once: true })
    dialog.addEventListener("cancel", event => {
        event.preventDefault()
        owner.abort()
    }, { signal: owner.signal })
    try {
        dialog.showModal()
        const output = await modal.onFinish(owner.signal)
        return owner.signal.aborted ? null : output
    } finally {
        owner.abort()
    }
}

/// --- Helper Modals

// TODO: remove this
export async function showPrompt(prompt: string, promptInit?: PromptInit): Promise<string | null> {
    const modal = new PromptModal(prompt, promptInit)

    return await showModal(modal)
}

type PromptInit = {
    defaultValue?: string,
    name?: string,
    type?: "text" | "password",
}

class PromptModal extends FormModal<string> {
    private message: HTMLElement = document.createElement("p")
    private textInput: HTMLInputElement = document.createElement("input")

    constructor(prompt: string, init?: PromptInit) {
        super()

        this.message.innerText = prompt

        if (init?.type) {
            this.textInput.type = init?.type
        }
        if (init?.defaultValue) {
            this.textInput.defaultValue = init?.defaultValue
        }
        if (init?.name) {
            this.textInput.name = init?.name
        }
    }

    reset(): void {
        this.textInput.value = ""
    }
    submit(): string | null {
        return this.textInput.value
    }

    mountForm(form: HTMLFormElement): void {
        form.appendChild(this.message)
        form.appendChild(this.textInput)
    }
}

type MessageInit = {
    signal?: AbortSignal
}

export async function showMessage(message: string, init?: MessageInit) {
    const modal = new MessageModal(message, init)

    await showModal(modal)
}

class MessageModal implements Component, Modal<void> {

    private signal?: AbortSignal
    private textElement: HTMLElement = document.createElement("p")
    private okButton: HTMLButtonElement = document.createElement("button")

    constructor(message: string, init?: MessageInit) {
        const i = getTranslations(getCurrentLanguage()).modal
        this.textElement.innerText = message

        this.okButton.innerText = i.ok

        this.signal = init?.signal
    }

    mount(parent: Element): void {
        parent.appendChild(this.textElement)
        parent.appendChild(this.okButton)
    }
    unmount(parent: Element): void {
        parent.removeChild(this.textElement)
        parent.removeChild(this.okButton)
    }

    onFinish(abort: AbortSignal): Promise<void> {
        return new Promise(resolve => {
            if (abort.aborted || this.signal?.aborted) return resolve()
            const finish = () => resolve()
            abort.addEventListener("abort", finish, { once: true })
            this.signal?.addEventListener("abort", finish, { once: true, signal: abort })
            this.okButton.addEventListener("click", finish, { once: true, signal: abort })
        })
    }
}

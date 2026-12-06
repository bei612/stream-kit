import { Component } from "../index"
import { getCurrentLanguage, getTranslations } from "../../i18n"
import { Modal } from "./index"

export abstract class FormModal<Output> implements Component, Modal<Output | null> {

    private formElement: HTMLFormElement = document.createElement("form")
    private mounted: boolean = false
    private submitButton: HTMLButtonElement = document.createElement("button")
    protected readonly cancelButton: HTMLButtonElement = document.createElement("button")

    constructor(submitLabel?: string) {
        const i = getTranslations(getCurrentLanguage()).modal
        this.submitButton.type = "submit"
        this.submitButton.innerText = submitLabel ?? i.ok

        this.cancelButton.type = "button"
        this.cancelButton.innerText = i.cancel

        this.formElement.addEventListener("submit", (event) => event.preventDefault())
    }

    abstract reset(): void
    abstract submit(): Output | null

    abstract mountForm(form: HTMLFormElement): void

    protected cancel(): void {
        this.cancelButton.click()
    }

    mount(parent: Element): void {
        if (!this.mounted) {
            this.mountForm(this.formElement)
            this.formElement.appendChild(this.submitButton)
            this.formElement.appendChild(this.cancelButton)
            this.mounted = true
        }

        this.reset()

        parent.appendChild(this.formElement)
    }
    unmount(parent: Element): void {
        parent.removeChild(this.formElement)
    }

    onFinish(signal: AbortSignal): Promise<Output | null> {
        if (signal.aborted) return Promise.resolve(null)
        const abortController = new AbortController()

        return new Promise(resolve => {
            signal.addEventListener("abort", () => {
                abortController.abort()
                resolve(null)
            }, { once: true, signal: abortController.signal })

            this.formElement.addEventListener("submit", event => {
                const output = this.submit()

                if (output == null) {
                    return
                }

                abortController.abort()
                resolve(output)
            }, { signal: abortController.signal })

            this.cancelButton.addEventListener("click", event => {
                event.preventDefault()

                abortController.abort()
                resolve(null)
            }, { signal: abortController.signal })
        })
    }
}

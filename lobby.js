import { GridIcon, GridLayout } from "./SquidlyUtilities/GridLayout/grid-icons.js";
import { ShadowElement } from "./SquidlyUtilities/SvgPlus/shadow-element.js";
import * as Devices from "./SquidlyUtilities/StreamsAndDevices/device-manager.js";
import { Icon } from "./SquidlyUtilities/Icons/icons.js";
import { SvgPlus } from "./SquidlyUtilities/SvgPlus/4.js";
import "./SquidlyUtilities/access-buttons.js";
import SquidlySG from "./squidly-stream.js";


class GL extends GridLayout {
    getBorderStyle() {
        let [br, bc] = super.getBorderStyle();
        return [15, 4];
    }
}

const DEVICE_TO_ICON = {
    videoinput: "camera",
    audioinput: "microphone",
    audiooutput: "speaker"
}

class PermissionsPopup extends SvgPlus {
    #mode = ""
    #isOpen = false
    constructor() {
        super("permissions-popup")

        this.createChild("div",{class:"background"});
        let dp = this.createChild("div", {
            class:"message",
            events: {
                click: e => e.stopPropagation()
            }
        });
        dp.createChild(Icon, {}, "permissions", true)

        let micMessage = dp.createChild("div", {class: "microphone"})
        micMessage.createChild("h1", {content: "Would you like to use your microphone during the session?"});
        micMessage.createChild("p", {content: "You can still mute your microphone at any time during the session."});

        let camMessage = dp.createChild("div", {class: "camera"})
        camMessage.createChild("h1", {content: "Would you like to use your webcam during the session?"});
        camMessage.createChild("p", {content: "This is required if you want to use webcam eyegaze. You can still turn it off anytime."});

        dp.createChild("camera")
        dp.createChild("microphone");
        dp.createChild("usermedia");

        dp.createChild("div", {
            class: "close-button", 
            events: { click: this.close.bind(this) }
        }).createChild(Icon, {}, "close");

        this.events = { click: this.close.bind(this) }
    }

    set mode(mode) {
        this.#mode = mode;
        let m = mode == "camera" || mode == "videoinput" ? "camera" : "microphone"
        this.setAttribute("mode",m)
    }
    get mode() { return this.#mode }

    get isOpen() { return this.#isOpen }

    close() {
        this.#isOpen = false
        this.toggleAttribute("open", false)
    }

    open() {
        this.#isOpen = true
        this.toggleAttribute("open", true)
    }
}


class LobbyWindow extends ShadowElement {

    #initial = true;

    constructor(el = "lobby-window") {
        super(el);

        let va = this.createChild("div", {class: "video-area"});
        let v = va.createChild("video", {
            autoplay: true,
        });
        v.muted = true;
        v.srcObject = SquidlySG.output
        this.video = v;

        this.videoIcons = GL.byName(
            va.createChild(GL, {class: "toggles"}, 1, 5).addGridIcons([[
                {
                    symbol: "microphone",
                    colorTheme: "gray",
                    name: "audioinput",
                    events: {
                        "access-click": () => this.toggleDeviceState("audioinput")
                    }
                },
                {
                    symbol: "camera",
                    colorTheme: "gray",
                    name: "videoinput",
                    events: {
                        "access-click": () => this.toggleDeviceState("videoinput")
                    }   
                },
                {
                    symbol: "mirror",
                    colorTheme: "gray",
                    name: "mirror",
                    events: {
                        "access-click": () => this.toggleMirror()
                    }
                }
            ]], 0,1)
        )



        let lc = this.createChild(GL, {class: "controls left"}, 7, 2);
        let rc = this.createChild(GL, {class: "controls right"}, 7, 2);

        this.iconsSide = GL.byName(lc.addGridIcons([
            [{
                symbol: "help",
                colorTheme: "purple",
                type: "folder",
                displayValue: "help",
                name: "help"
            }],
            [{
                symbol: "background-virtual",
                colorTheme: "green",
                type: "folder",
                displayValue: "virtual background",
                name: "virtual"
            }],
            [{
                symbol: "background-blur",
                colorTheme: "blue",
                type: "folder",
                displayValue: "blur background",
                name: "blur"
            }]
        ], 2, 1));

        this.deviceIcons = GL.byName(
            rc.addGridIcons(
                Object.entries(DEVICE_TO_ICON).map(([type, symbol]) => [{
                    symbol,
                    name: type,
                    type: "folder",
                    colorTheme: "action",
                    displayValue: symbol,
                    events: {
                        "access-click": () => this.setSelectedDeviceList(type)
                    }
                }
            ]) , 2, 0)
        );

        this.createChild(GL,{class: "join"},1,1).addGridIcon({
            colorTheme: "join",
            displayValue: "Join the Session"
        }, 0, 0)

        let la = this.createChild("div", {class: "logo-area"})
        la.createChild("squidly-loader");

        let h = this.createChild("div", {class: "header"})
        
        h.createChild("h1", {content: "Gabriel's Meeting"});
        h.createChild("p", {content: "10 December ~ 9:30 - 10:30 ~ Host has joined"});


        this.deviceLists = this.createChild("div",{class:"device-lists"})

  
        this.permissionsPopup = this.createChild(PermissionsPopup);


        Devices.onChange(this.updateDeviceLists.bind(this));
    }

    openPermissions(type) {
        this.permissionsPopup.mode = type;
        this.permissionsPopup.open();
    }

    setSelectedDeviceList(type) {
        let state = Devices.getState();

        if (!state[type].permission) {
            this.openPermissions(type)
            type = null;
        } else {
            this.deviceLists.setAttribute("mode", type);
        }


        for (const key in this.deviceIcons) {
            this.deviceIcons[key].highlight = key === type
        }
    }
    
    updateDeviceLists() {
        const deviceList = Devices.getState();
        const {selectedDevices, deviceState} = this;

        this.deviceLists.innerHTML = "";
        let closePopup = null;
        for (let key in this.deviceIcons) {
            let icon = DEVICE_TO_ICON[key]
            const {devices, permission} = deviceList[key];

            const selectedDeviceID = selectedDevices[key]
            const selectedDevice = devices.find(d => d.deviceId == selectedDeviceID)
            if (selectedDeviceID && !selectedDevice) {
                this.removeTrack(key)
            }

            if (permission && this.permissionsPopup.isOpen && key == this.permissionsPopup.mode) {
                closePopup = key;
            }

            // Update icon states
            [this.deviceIcons[key], this.videoIcons[key]]
            .filter(Boolean).forEach(i => {
                i.symbol = permission && deviceState[key] ? icon : icon + "-off";
                i.toggleAttribute("no-permission", !permission);
            });
           
            this.deviceLists.createChild(GL, {
                key,
                styles: {
                    "grid-column": "5",
                    "grid-row": "3" + (devices.length > 1 ? " / span " + devices.length : "")
                }
            }, devices.length, 1)
            .addGridIcons(devices.map(d => [{
                displayValue: Devices.formatName(d)[0],
                colorTheme: "normal",
                highlight: selectedDevice ? d == selectedDevice : d.isDefault
            }]), 0, 0)
        }

        if (deviceList.audioinput.permission && !SquidlySG.input.audioTrack) {
            SquidlySG.input.getAudio()
        }

        if (deviceList.videoinput.permission && !SquidlySG.input.videoTrack) {
            SquidlySG.input.getVideo()
        }

        this.videoIcons.mirror.disabled = !deviceList.videoinput.permission;

        if (closePopup) {
            this.permissionsPopup.close();
            this.setSelectedDeviceList(closePopup)
        }
    }



    removeTrack(key) {
        if (key == "videoinput") SquidlySG.input.removeVideo()
        else if (key == "audioinput") SquidlySG.input.removeAudio()
    }
    
    toggleDeviceState(key) {
        key += "Enabled"
        SquidlySG.input[key] = !SquidlySG.input[key]
    }

    toggleMirror() {
        this.video.toggleAttribute("mirror");
        this.videoIcons.mirror.toggleAttribute("flip", this.video.hasAttribute("mirror"))
    }

    get deviceState() {
        return {
            videoinput: SquidlySG.input.videoTrack,
            audioinput: SquidlySG.input.audioTrack,
            audiooutput: false
        }
    }

    get selectedDevices() {
        return {
            videoinput: SquidlySG.input.videoID,
            audioinput: SquidlySG.input.audioID,
            audiooutput: null
        }
    }

    static get usedStyleSheets() {
        return [
            import.meta.resolve("./style.css"),
            import.meta.resolve("./ICSS_VCIcons/icons.css"),
            ...GridIcon.usedStyleSheets
        ];
    }
}
await LobbyWindow.loadStyleSheets()
document.body.appendChild(new LobbyWindow());   
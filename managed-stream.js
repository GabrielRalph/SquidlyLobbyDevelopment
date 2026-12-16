class ManagedStream extends MediaStream {
    constructor() {
        super();
    }

    set audioEnabled(value) { this.audioTrack.enabled = value; }
    get audioEnabled() { return this.audioTrack.enabled; }
    set videoEnabled(value) { this.mainVideoTrack.enabled = value; }
    get videoEnabled() { return this.mainVideoTrack.enabled; }

    get mainVideoTrack() { return this.getVideoTracks()[0]; }
    get audioTrack() { return this.getAudioTracks()[0]; }


    async getWebcam(deviceID, options) {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({video: {deviceId: {exact: deviceID}}, ...options});
            const track = stream.getVideoTracks()[0]
            if (this.mainVideoTrack) this.removeTrack(this.mainVideoTrack)
            track.addEventListener('ended', () => {
                if (this.mainVideoTrack === track) this.removeTrack(track)
            })
            this.addTrack(track)
        } catch(e) {

        }
    }

    async getAudio(deviceID, options) {
        try {
            const stream = await navigator.mediaDevices.getUserMedia({audio: {deviceId: {exact: deviceID}}, ...options});
            const track = stream.getAudioTracks()[0]
            if (this.audioTrack) this.removeTrack(this.audioTrack)
            track.addEventListener('ended', () => {
                if (this.audioTrack === track) this.removeTrack(track)
            })
            this.addTrack(track)
        } catch (e) {

        }
    }
}
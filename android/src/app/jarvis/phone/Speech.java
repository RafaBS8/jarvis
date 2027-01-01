package app.jarvis.phone;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import java.util.List;
import java.util.Locale;

/**
 * The phone's own ears and voice, for the page. Every method runs on the main
 * thread; what happens is reported through Page.
 */
final class Speech {
    interface Page {
        /** "partial", "heard", "deaf" or "spoken", with its text. */
        void tell(String event, String text);
    }

    private final Context context;
    private final Page page;
    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recogniser;
    private TextToSpeech voice;
    /** Goes up on every start and cancel, so old callbacks are ignored. */
    private int turn;

    Speech(Context context, Page page) {
        this.context = context;
        this.page = page;
    }

    void listen(String language) {
        listen(language, true);
    }

    private void listen(final String language, final boolean mayRetry) {
        cancel();
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            page.tell("deaf", "no-recogniser");
            return;
        }
        final int mine = turn;
        ComponentName google = google();
        recogniser = google == null
            ? SpeechRecognizer.createSpeechRecognizer(context)
            : SpeechRecognizer.createSpeechRecognizer(context, google);
        recogniser.setRecognitionListener(new RecognitionListener() {
            private String soFar = "";

            @Override public void onPartialResults(Bundle b) {
                String text = best(b);
                if (mine != turn || text.isEmpty()) return;
                soFar = text;
                page.tell("partial", text);
            }

            @Override public void onResults(Bundle b) {
                if (mine != turn) return;
                String text = best(b);
                finish("heard", text.isEmpty() ? soFar : text);
            }

            @Override public void onError(int error) {
                if (mine != turn) return;
                boolean nothingSaid = error == SpeechRecognizer.ERROR_NO_MATCH
                    || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT;
                boolean busy = error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                    || error == SpeechRecognizer.ERROR_CLIENT;
                if (busy && mayRetry) {
                    main.postDelayed(new Runnable() {
                        @Override public void run() {
                            if (mine == turn) listen(language, false);
                        }
                    }, 400);
                } else if (nothingSaid || !soFar.isEmpty()) {
                    finish("heard", soFar);
                } else {
                    finish("deaf", "error-" + error);
                }
            }

            private void finish(String event, String text) {
                cancel();
                page.tell(event, text);
            }

            @Override public void onReadyForSpeech(Bundle b) { }
            @Override public void onBeginningOfSpeech() { }
            @Override public void onRmsChanged(float db) { }
            @Override public void onBufferReceived(byte[] b) { }
            @Override public void onEndOfSpeech() { }
            @Override public void onEvent(int type, Bundle b) { }
        });
        Intent ask = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, language)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.getPackageName())
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        recogniser.startListening(ask);
    }

    void cancel() {
        turn++;
        if (recogniser != null) recogniser.destroy();
        recogniser = null;
    }

    /** Google's recogniser when it is there: Samsung's default can be its own. */
    private ComponentName google() {
        List<ResolveInfo> all = context.getPackageManager()
            .queryIntentServices(new Intent(RecognitionService.SERVICE_INTERFACE), 0);
        for (ResolveInfo r : all) {
            if ("com.google.android.googlequicksearchbox".equals(r.serviceInfo.packageName)) {
                return new ComponentName(r.serviceInfo.packageName, r.serviceInfo.name);
            }
        }
        return null;
    }

    private static String best(Bundle b) {
        List<String> all = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return all == null || all.isEmpty() || all.get(0) == null ? "" : all.get(0);
    }

    void speak(final String text, final String language) {
        if (voice == null) {
            voice = new TextToSpeech(context, new TextToSpeech.OnInitListener() {
                @Override public void onInit(final int status) {
                    main.post(new Runnable() {
                        @Override public void run() {
                            if (status == TextToSpeech.SUCCESS) say(text, language);
                            else page.tell("spoken", "");
                        }
                    });
                }
            });
            voice.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                @Override public void onStart(String id) { }
                @Override public void onDone(String id) { page.tell("spoken", ""); }
                @Override public void onError(String id) { page.tell("spoken", ""); }
            });
        } else {
            say(text, language);
        }
    }

    private void say(String text, String language) {
        if (voice == null) return;
        voice.setLanguage(Locale.forLanguageTag(language));
        if (voice.speak(text, TextToSpeech.QUEUE_FLUSH, null, "jarvis") != TextToSpeech.SUCCESS) {
            page.tell("spoken", "");
        }
    }

    void quiet() {
        if (voice != null) voice.stop();
    }

    void close() {
        cancel();
        if (voice != null) voice.shutdown();
        voice = null;
    }
}

package com.openmausbot.companion.dictation;

import ai.onnxruntime.*;
import java.io.*;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.*;
import java.util.regex.*;

public final class LocalModels implements AutoCloseable {
    public interface Resources {
        ByteBuffer model(String name) throws IOException;
        InputStream open(String name) throws IOException;
    }

    private final Resources files;
    private final OrtEnvironment env = OrtEnvironment.getEnvironment();
    private final List<OrtSession> sessions = new ArrayList<>();
    private OrtSession features, encoder, decoder, joiner, kitten;
    private List<String> vocabulary;
    private final Map<String, String> lexicon = new HashMap<>();
    private String alphabet;
    private final float[][] styles = new float[400][256];

    public LocalModels(Resources files) { this.files = files; }

    private OrtSession load(String name) throws IOException, OrtException {
        try (var opts = new OrtSession.SessionOptions()) {
            opts.setIntraOpNumThreads(4);
            opts.setInterOpNumThreads(1);
            opts.setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT);
            var session = env.createSession(files.model(name + ".onnx"), opts);
            sessions.add(session);
            return session;
        }
    }

    private BufferedReader reader(String name) throws IOException {
        return new BufferedReader(new InputStreamReader(files.open(name), "UTF-8"));
    }

    public void prepareRecognition() throws IOException, OrtException {
        try (var input = reader("english.txt")) {
            vocabulary = new ArrayList<>();
            String token;
            while ((token = input.readLine()) != null) vocabulary.add(token);
            if (vocabulary.size() != 1056) throw new IOException("Invalid English vocabulary");
        }
        features = load("kaldi");
        encoder = load("encoder.int8");
        decoder = load("decoder.int8");
        joiner = load("joiner.int8");
    }

    private Object[] infer(OrtSession model, Object... pairs) throws OrtException {
        Map<String, OnnxTensor> inputs = new HashMap<>();
        try {
            for (int i = 0; i < pairs.length; i += 2)
                inputs.put((String) pairs[i], OnnxTensor.createTensor(env, pairs[i+1]));
            try (var outputs = model.run(inputs)) {
                Object[] result = new Object[outputs.size()];
                for (int i = 0; i < result.length; i++) result[i] = outputs.get(i).getValue();
                return result;
            }
        } finally {
            for (var input : inputs.values()) input.close();
        }
    }

    private static int maximum(float[] scores, int start, int end) {
        int best = start;
        for (int i = start + 1; i < end; i++) if (scores[i] > scores[best]) best = i;
        return best;
    }

    public String recognize(float[] audio) throws OrtException, InterruptedException {
        if (audio.length < 1600) return "";
        if (audio.length > 240000) throw new IllegalArgumentException("Utterance too long");
        var mel = infer(features, "waveforms", new float[][]{audio}, "waveforms_lens", new long[]{audio.length});
        var encoded = infer(encoder, "features", mel[0], "features_lens", mel[1], "language_id", new long[]{0});
        float[][] frames = ((float[][][]) encoded[0])[0];
        long length = ((long[]) encoded[1])[0];
        long[][] context = new long[1][2];
        Object h = new float[1][1][512], c = new float[1][1][512], prediction = null;
        StringBuilder line = new StringBuilder();
        int emitted = 0;
        for (int position = 0; position < length;) {
            if (Thread.interrupted()) throw new InterruptedException();
            if (prediction == null) {
                var result = infer(decoder, "tokens", context, "h", h, "c", c);
                prediction = result[0];
                h = result[1];
                c = result[2];
            }
            var scores = infer(joiner, "encoder_out", new float[][]{frames[position]}, "decoder_out", prediction);
            int token = maximum(((float[][]) scores[0])[0], 0, vocabulary.size());
            float[] durations = ((float[][]) scores[1])[0];
            int step = maximum(durations, token == 0 ? 1 : 0, durations.length);
            if (token != 0) {
                context[0][0] = context[0][1];
                context[0][1] = token;
                prediction = null;
                emitted++;
                if (token != 12) line.append(vocabulary.get(token));
            }
            if (step > 0 || emitted == 5) {
                position += Math.max(1, step);
                emitted = 0;
            }
        }
        return line.toString().trim();
    }

    public void preparePlayback() throws IOException, OrtException {
        try (var reader = reader("symbols.txt")) { alphabet = reader.readLine(); }
        try (var reader = reader("phonemes.tsv")) {
            String row;
            while ((row = reader.readLine()) != null) {
                int tab = row.indexOf('\t');
                if (tab > 0) lexicon.put(row.substring(0, tab), row.substring(tab + 1));
            }
        }
        byte[] data = new byte[400 * 256 * 4];
        try (var input = new DataInputStream(files.open("bella.bin"))) { input.readFully(data); }
        var floats = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN).asFloatBuffer();
        for (var style : styles) floats.get(style);
        kitten = load("kitten_tts_nano_v0_8");
    }

    private static final String[] DIGITS = "zero one two three four five six seven eight nine".split(" ");
    private static final Pattern WORD = Pattern.compile("[a-z]+(?:'[a-z]+)*|[0-9]|[,;:]");
    private static final Pattern PHONE = Pattern.compile("[\\p{L}\\p{N}]+|[^\\s\\p{L}\\p{N}]");

    private String phonemes(String text) {
        StringJoiner parts = new StringJoiner(" ");
        Matcher words = WORD.matcher(text.toLowerCase(Locale.US));
        while (words.find()) {
            String word = words.group();
            if (Character.isDigit(word.charAt(0))) word = DIGITS[word.charAt(0) - '0'];
            if (lexicon.containsKey(word)) parts.add(lexicon.get(word));
            else for (char ch : word.toCharArray()) parts.add(lexicon.getOrDefault(String.valueOf(ch), String.valueOf(ch)));
        }
        StringJoiner tokens = new StringJoiner(" ");
        Matcher phones = PHONE.matcher(parts.toString());
        while (phones.find()) tokens.add(phones.group());
        return tokens.toString();
    }

    public float[] speak(String text) throws OrtException {
        String phones = phonemes(text);
        if (phones.isEmpty()) return new float[0];
        long[] ids = (phones + " ,").chars().map(alphabet::lastIndexOf).filter(i -> i >= 0).asLongStream().toArray();
        if (ids.length > 400) {
            int middle = text.length() / 2;
            int space = text.lastIndexOf(' ', middle);
            int split = space > 0 ? space : middle;
            float[] left = speak(text.substring(0, split));
            float[] right = speak(text.substring(split).trim());
            float[] audio = Arrays.copyOf(left, left.length + right.length);
            System.arraycopy(right, 0, audio, left.length, right.length);
            return audio;
        }
        long[][] tokens = new long[1][ids.length + 2];
        System.arraycopy(ids, 0, tokens[0], 1, ids.length);
        var outputs = infer(kitten, "input_ids", tokens, "style", new float[][]{styles[Math.min(text.length()+1,399)]},
            "speed", new float[]{1.65f * 0.8f});
        float[] audio = (float[]) outputs[0];
        return Arrays.copyOf(audio, Math.max(0, audio.length - 5000));
    }

    @Override public void close() throws OrtException {
        for (var session : sessions) session.close();
        sessions.clear();
    }
}

import com.openmausbot.companion.dictation.LocalModels;
import java.io.*;
import java.nio.*;
import java.nio.channels.FileChannel;
import java.nio.file.*;

public class ModelCheck {
    public static void main(String[] args) throws Exception {
        Path root = Path.of(args[0]);
        var files = new LocalModels.Resources() {
            public ByteBuffer model(String name) throws IOException {
                try (var file = FileChannel.open(root.resolve(name))) {
                    return file.map(FileChannel.MapMode.READ_ONLY, 0, file.size());
                }
            }
            public InputStream open(String name) throws IOException { return Files.newInputStream(root.resolve(name)); }
        };
        try (var models = new LocalModels(files)) {
            models.preparePlayback();
            models.prepareRecognition();
            float[] audio = models.speak("The blue train arrives at nine tomorrow");
            float[] input = new float[audio.length * 2 / 3];
            for (int i = 0; i < input.length; i++) input[i] = audio[i * 3 / 2];
            String text = models.recognize(input);
            System.out.println(text);
            if (!text.toLowerCase().contains("blue train") || !text.toLowerCase().contains("tomorrow"))
                throw new AssertionError(text);
            if (!models.recognize(new float[16000]).isEmpty()) throw new AssertionError("Silence");
        }
    }
}

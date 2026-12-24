# Встроенная нейросеть помощника

`e5-ru.bin` — [multilingual-e5-small](https://huggingface.co/intfloat/multilingual-e5-small)
(intfloat, лицензия MIT: Wang и др., «Multilingual E5 Text Embeddings», 2024) с 8-битными весами из
[Xenova/multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small).

Изменения: оставлены только русские и частые латинские части слов (34 019 из 250 002), формат файла
свой — его читает `js/features/novice/novice-bert-int8.js`. Сборка:
`scripts/build-novice-e5.py <папка с model_quantized.onnx и tokenizer.json> assets/novice-model/e5-ru.bin`.

Файл не входит в обязательный кэш приложения: скачивается один раз, когда помощник включён, и
хранится в браузере. Данные базы никуда не отправляются — векторы считаются на компьютере.

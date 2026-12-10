(function () {
    "use strict";

    const TIME_ZONE = "America/New_York";
    const AXIS_FORMATS = {
        "1d": { hour: "numeric", minute: "2-digit" },
        "5d": { weekday: "short", hour: "numeric" },
        "1mo": { month: "short", day: "numeric" },
        "6mo": { month: "short", day: "numeric" },
        "1y": { month: "short", year: "2-digit" },
        "5y": { month: "short", year: "numeric" },
    };
    const TOOLTIP_FORMATS = {
        intraday: { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
        daily: { month: "short", day: "numeric", year: "numeric" },
    };
    const PADDING = { top: 14, right: 62, bottom: 26, left: 10 };
    const VOLUME_SHARE = 0.2;
    const VOLUME_GAP = 8;
    const compactNumber = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });

    function formatTime(seconds, options) {
        return new Intl.DateTimeFormat("en-US", { ...options, timeZone: TIME_ZONE }).format(new Date(seconds * 1000));
    }

    function formatPrice(value, currency) {
        try {
            return new Intl.NumberFormat("en-US", { style: "currency", currency: currency || "USD" }).format(value);
        } catch {
            return value.toFixed(2);
        }
    }

    function formatPercent(value) {
        return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
    }

    class PriceChart {
        constructor(canvas) {
            this.canvas = canvas;
            this.ctx = canvas.getContext("2d");
            this.state = { series: [], range: "1mo", mode: "price", currency: "USD", showVolume: true };
            this.hoverX = null;
            this.geometry = null;

            const track = (event) => {
                const rect = canvas.getBoundingClientRect();
                this.hoverX = event.clientX - rect.left;
                this.draw();
            };
            canvas.addEventListener("pointermove", track);
            canvas.addEventListener("pointerdown", track);
            canvas.addEventListener("pointerleave", () => {
                this.hoverX = null;
                this.draw();
            });

            if (typeof ResizeObserver === "function") {
                new ResizeObserver(() => this.draw()).observe(canvas.parentElement);
            }
        }

        setData(data) {
            Object.assign(this.state, data);
            this.hoverX = null;
            this.draw();
        }

        // Series values are plotted as percent change from each series' first point when comparing.
        prepare() {
            const { series, mode } = this.state;
            return series
                .filter((item) => item.points && item.points.length > 1)
                .map((item) => {
                    const base = item.points[0].c;
                    return {
                        ...item,
                        values: item.points.map((point) => (mode === "percent" ? (point.c / base - 1) * 100 : point.c)),
                    };
                });
        }

        draw() {
            const { canvas, ctx } = this;
            const rect = canvas.getBoundingClientRect();
            if (!rect.width || !rect.height) return;

            const dpr = window.devicePixelRatio || 1;
            const pixelWidth = Math.round(rect.width * dpr);
            const pixelHeight = Math.round(rect.height * dpr);
            if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
                canvas.width = pixelWidth;
                canvas.height = pixelHeight;
            }
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, rect.width, rect.height);

            const styles = getComputedStyle(canvas);
            const theme = {
                grid: styles.getPropertyValue("--chart-grid").trim() || "#e8edf2",
                text: styles.getPropertyValue("--chart-text").trim() || "#748493",
                up: styles.getPropertyValue("--chart-up").trim() || "#07866c",
                down: styles.getPropertyValue("--chart-down").trim() || "#d64545",
                tooltipBg: styles.getPropertyValue("--chart-tooltip-bg").trim() || "#102b38",
                tooltipText: styles.getPropertyValue("--chart-tooltip-text").trim() || "#ffffff",
                font: styles.fontFamily || "sans-serif",
            };

            const series = this.prepare();
            if (series.length === 0) {
                this.geometry = null;
                ctx.fillStyle = theme.text;
                ctx.font = `13px ${theme.font}`;
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText("No chart data to display", rect.width / 2, rect.height / 2);
                return;
            }

            const { mode, range, showVolume, currency } = this.state;
            const single = series.length === 1;
            const volumeEnabled = showVolume && single && mode === "price";
            const plotWidth = rect.width - PADDING.left - PADDING.right;
            const plotHeight = rect.height - PADDING.top - PADDING.bottom;
            const volumeHeight = volumeEnabled ? plotHeight * VOLUME_SHARE : 0;
            const priceHeight = plotHeight - volumeHeight - (volumeEnabled ? VOLUME_GAP : 0);

            // Single series use evenly spaced points so overnight and weekend gaps do not distort the line.
            const times = series.flatMap((item) => [item.points[0].t, item.points[item.points.length - 1].t]);
            const minTime = Math.min(...times);
            const maxTime = Math.max(...times);
            const xOf = (item, index) => PADDING.left + (single
                ? (index / (item.points.length - 1)) * plotWidth
                : ((item.points[index].t - minTime) / (maxTime - minTime || 1)) * plotWidth);

            const referenceLine = single && mode === "price" && range === "1d" ? series[0].previousClose : null;
            const allValues = series.flatMap((item) => item.values);
            if (mode === "percent") allValues.push(0);
            if (referenceLine) allValues.push(referenceLine);
            let low = Math.min(...allValues);
            let high = Math.max(...allValues);
            if (low === high) {
                low -= 1;
                high += 1;
            }
            const margin = (high - low) * 0.08;
            low -= margin;
            high += margin;
            const yOf = (value) => PADDING.top + ((high - value) / (high - low)) * priceHeight;
            const formatValue = (value) => (mode === "percent" ? formatPercent(value) : formatPrice(value, currency));

            ctx.font = `11px ${theme.font}`;
            ctx.lineWidth = 1;
            ctx.textBaseline = "middle";
            ctx.textAlign = "left";
            for (let tick = 0; tick <= 4; tick += 1) {
                const value = low + ((high - low) * tick) / 4;
                const y = yOf(value);
                ctx.strokeStyle = theme.grid;
                ctx.beginPath();
                ctx.moveTo(PADDING.left, y);
                ctx.lineTo(PADDING.left + plotWidth, y);
                ctx.stroke();
                ctx.fillStyle = theme.text;
                ctx.fillText(formatValue(value), PADDING.left + plotWidth + 8, y);
            }

            if (mode === "percent") {
                ctx.strokeStyle = theme.text;
                ctx.setLineDash([4, 4]);
                ctx.beginPath();
                ctx.moveTo(PADDING.left, yOf(0));
                ctx.lineTo(PADDING.left + plotWidth, yOf(0));
                ctx.stroke();
                ctx.setLineDash([]);
            } else if (referenceLine) {
                ctx.strokeStyle = theme.text;
                ctx.setLineDash([3, 5]);
                ctx.beginPath();
                ctx.moveTo(PADDING.left, yOf(referenceLine));
                ctx.lineTo(PADDING.left + plotWidth, yOf(referenceLine));
                ctx.stroke();
                ctx.setLineDash([]);
            }

            const main = series[0];
            const colors = series.map((item, index) =>
                single ? (main.values[main.values.length - 1] >= main.values[0] ? theme.up : theme.down)
                    : item.color || theme.up
            );

            if (volumeEnabled) {
                const maxVolume = Math.max(...main.points.map((point) => point.v), 1);
                const volumeTop = PADDING.top + priceHeight + VOLUME_GAP;
                const barWidth = Math.max(1, (plotWidth / main.points.length) * 0.7);
                ctx.globalAlpha = 0.3;
                ctx.fillStyle = colors[0];
                main.points.forEach((point, index) => {
                    const barHeight = (point.v / maxVolume) * volumeHeight;
                    ctx.fillRect(xOf(main, index) - barWidth / 2, volumeTop + volumeHeight - barHeight, barWidth, barHeight);
                });
                ctx.globalAlpha = 1;
            }

            series.forEach((item, seriesIndex) => {
                ctx.beginPath();
                item.values.forEach((value, index) => {
                    const x = xOf(item, index);
                    const y = yOf(value);
                    if (index === 0) ctx.moveTo(x, y);
                    else ctx.lineTo(x, y);
                });

                if (single) {
                    const gradient = ctx.createLinearGradient(0, PADDING.top, 0, PADDING.top + priceHeight);
                    gradient.addColorStop(0, `${colors[0]}33`);
                    gradient.addColorStop(1, `${colors[0]}00`);
                    ctx.save();
                    ctx.lineTo(xOf(item, item.values.length - 1), PADDING.top + priceHeight);
                    ctx.lineTo(xOf(item, 0), PADDING.top + priceHeight);
                    ctx.closePath();
                    ctx.fillStyle = gradient;
                    ctx.fill();
                    ctx.restore();

                    ctx.beginPath();
                    item.values.forEach((value, index) => {
                        const x = xOf(item, index);
                        const y = yOf(value);
                        if (index === 0) ctx.moveTo(x, y);
                        else ctx.lineTo(x, y);
                    });
                }

                ctx.strokeStyle = colors[seriesIndex];
                ctx.lineWidth = 2;
                ctx.lineJoin = "round";
                ctx.stroke();
            });

            const axisFormat = AXIS_FORMATS[range] || AXIS_FORMATS["1mo"];
            ctx.fillStyle = theme.text;
            ctx.textBaseline = "top";
            const labelCount = rect.width < 420 ? 3 : 5;
            const labelY = rect.height - PADDING.bottom + 8;
            for (let label = 0; label < labelCount; label += 1) {
                const fraction = label / (labelCount - 1);
                let seconds;
                if (single) {
                    seconds = main.points[Math.round(fraction * (main.points.length - 1))].t;
                } else {
                    seconds = minTime + (maxTime - minTime) * fraction;
                }
                ctx.textAlign = label === 0 ? "left" : label === labelCount - 1 ? "right" : "center";
                ctx.fillText(formatTime(seconds, axisFormat), PADDING.left + fraction * plotWidth, labelY);
            }

            this.geometry = { series, single, xOf, yOf, plotWidth, minTime, maxTime, colors, formatValue, theme, rect };
            if (this.hoverX !== null) this.drawHover();
        }

        nearestIndex(item, x) {
            const { single, plotWidth, minTime, maxTime } = this.geometry;
            const count = item.points.length;
            if (single) {
                return Math.min(count - 1, Math.max(0, Math.round(((x - PADDING.left) / plotWidth) * (count - 1))));
            }

            const target = minTime + ((x - PADDING.left) / plotWidth) * (maxTime - minTime);
            let low = 0;
            let high = count - 1;
            while (low < high) {
                const mid = (low + high) >> 1;
                if (item.points[mid].t < target) low = mid + 1;
                else high = mid;
            }
            if (low > 0 && Math.abs(item.points[low - 1].t - target) <= Math.abs(item.points[low].t - target)) {
                return low - 1;
            }
            return low;
        }

        drawHover() {
            const { ctx, geometry, hoverX } = this;
            const { series, single, xOf, yOf, plotWidth, colors, formatValue, theme, rect } = geometry;
            if (hoverX < PADDING.left || hoverX > PADDING.left + plotWidth) return;

            const hits = series.map((item) => {
                const index = this.nearestIndex(item, hoverX);
                return { item, index, point: item.points[index], value: item.values[index] };
            });
            const anchorX = xOf(hits[0].item, hits[0].index);

            ctx.strokeStyle = theme.text;
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(anchorX, PADDING.top);
            ctx.lineTo(anchorX, rect.height - PADDING.bottom);
            ctx.stroke();
            ctx.setLineDash([]);

            hits.forEach((hit, hitIndex) => {
                ctx.fillStyle = colors[hitIndex];
                ctx.strokeStyle = theme.tooltipText;
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(xOf(hit.item, hit.index), yOf(hit.value), 4, 0, Math.PI * 2);
                ctx.fill();
                ctx.stroke();
            });

            const intraday = ["1d", "5d"].includes(this.state.range);
            const lines = [{ text: formatTime(hits[0].point.t, TOOLTIP_FORMATS[intraday ? "intraday" : "daily"]) }];
            hits.forEach((hit, hitIndex) => {
                const label = single ? "" : `${hit.item.label}  `;
                lines.push({ text: `${label}${formatValue(hit.value)}`, color: single ? null : colors[hitIndex], bold: true });
            });
            if (single && this.state.showVolume && this.state.mode === "price") {
                lines.push({ text: `Volume ${compactNumber.format(hits[0].point.v)}` });
            }

            ctx.font = `12px ${theme.font}`;
            const boxWidth = Math.max(...lines.map((line) => ctx.measureText(line.text).width)) + 28;
            const boxHeight = lines.length * 18 + 12;
            let boxX = anchorX + 14;
            if (boxX + boxWidth > rect.width - 4) boxX = anchorX - boxWidth - 14;
            boxX = Math.max(4, boxX);
            const boxY = PADDING.top + 4;

            ctx.fillStyle = theme.tooltipBg;
            ctx.beginPath();
            ctx.roundRect(boxX, boxY, boxWidth, boxHeight, 8);
            ctx.fill();

            ctx.textAlign = "left";
            ctx.textBaseline = "middle";
            lines.forEach((line, lineIndex) => {
                const y = boxY + 6 + lineIndex * 18 + 9;
                if (line.color) {
                    ctx.fillStyle = line.color;
                    ctx.fillRect(boxX + 10, y - 4, 8, 8);
                }
                ctx.fillStyle = theme.tooltipText;
                ctx.globalAlpha = lineIndex === 0 ? 0.7 : 1;
                ctx.fillText(line.text, boxX + (line.color ? 24 : 12), y);
                ctx.globalAlpha = 1;
            });
        }
    }

    window.PriceChart = PriceChart;
})();

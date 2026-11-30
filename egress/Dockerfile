FROM alpine:3.20

RUN apk add --no-cache bash dnsmasq ipset iptables ip6tables tini

COPY entrypoint.sh /usr/local/bin/egress
RUN chmod +x /usr/local/bin/egress

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/egress"]
